//! Terminals on the server (`Call::PtyOpen` and the `Pty*` envelopes).
//!
//! Each terminal is a portable-pty pair with three threads of its own, never
//! a request worker: one writes keystrokes, one waits for the process, one
//! reads output. The reader sends at most `PTY_CHUNK` bytes a frame and stops
//! reading while `PTY_WINDOW` bytes are uncredited, so a flood waits in the
//! terminal (as it would locally) instead of filling the stream that file
//! replies share. `PtyExit` follows the last `PtyData`: the waiter takes the
//! reader's last word (or gives up on it after `DRAIN` without output, when
//! a background process still holds the terminal) before it reports the
//! end. Output waiting only for the client's credit is not given up on.

use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::RecvTimeoutError;
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::thread;
use std::time::Duration;

use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use terax_pty_core::integration;
use terax_remote_protocol::message::{Envelope, PtyId, PtySpec, PTY_CHUNK, PTY_WINDOW};

/// Sends an envelope to the client; it may be gone, which the read loop
/// notices on its own.
pub type Emit = Arc<dyn Fn(Envelope) + Send + Sync>;

/// How long an ended process's terminal may stay quiet before `PtyExit`
/// gives up on the rest of its output.
const DRAIN: Duration = Duration::from_secs(2);

/// Bytes sent and not yet credited, and whether the terminal has ended.
#[derive(Default)]
struct Window {
    state: Mutex<(u64, bool)>,
    changed: Condvar,
    /// Every byte sent so far, to tell a terminal still draining from one
    /// that has gone quiet.
    sent: AtomicU64,
}

impl Window {
    fn sent(&self) -> u64 {
        self.sent.load(Ordering::SeqCst)
    }

    /// The reader waits only for the client's credit.
    fn is_full(&self) -> bool {
        let state = self.state.lock().unwrap();
        state.0 >= PTY_WINDOW && !state.1
    }

    /// Waits for room in the window and returns how much there is (a
    /// read may take no more, so the window is never exceeded); `None` once
    /// the terminal has ended. A credit that lands later only adds room.
    fn wait_for_room(&self) -> Option<u64> {
        let mut state = self.state.lock().unwrap();
        while state.0 >= PTY_WINDOW && !state.1 {
            state = self.changed.wait(state).unwrap();
        }
        (!state.1).then(|| PTY_WINDOW - state.0)
    }

    fn credit(&self, bytes: u64) {
        let mut state = self.state.lock().unwrap();
        state.0 = state.0.saturating_sub(bytes);
        self.changed.notify_all();
    }

    fn end(&self) {
        self.state.lock().unwrap().1 = true;
        self.changed.notify_all();
    }
}

struct Pty {
    input: mpsc::Sender<Vec<u8>>,
    /// Dropped when the process ends (on Windows that is what ends the
    /// reader); `None` from then on.
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    window: Window,
    /// Held while a `PtyData` or the `PtyExit` is sent; true once the exit
    /// has been, so nothing follows it.
    ended: Mutex<bool>,
    /// Why it ended, when it did not end by itself.
    reason: Mutex<Option<String>>,
}

impl Pty {
    fn kill(&self, reason: &str) {
        self.reason
            .lock()
            .unwrap()
            .get_or_insert_with(|| reason.to_string());
        let _ = self.killer.lock().unwrap().kill();
    }
}

/// A session's terminals by id.
#[derive(Clone, Default)]
pub struct Ptys(Arc<Mutex<HashMap<PtyId, Arc<Pty>>>>);

impl Ptys {
    /// Starts a terminal in `cwd` (already checked against the roots);
    /// returns the program it runs.
    pub fn open(
        &self,
        id: PtyId,
        spec: &PtySpec,
        cwd: &str,
        home: Option<&str>,
        emit: Emit,
    ) -> io::Result<String> {
        if self.0.lock().unwrap().contains_key(&id) {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                format!("terminal {id} is already open"),
            ));
        }
        let size = PtySize {
            rows: spec.rows.max(1),
            cols: spec.cols.max(1),
            pixel_width: 0,
            pixel_height: 0,
        };
        let pair = native_pty_system().openpty(size).map_err(other)?;
        let (cmd, program) = command(spec, cwd, home)?;
        let mut child = pair.slave.spawn_command(cmd).map_err(other)?;
        drop(pair.slave);
        let mut killer = child.clone_killer();
        let pipes = pair
            .master
            .try_clone_reader()
            .and_then(|reader| Ok((reader, pair.master.take_writer()?)));
        let (reader, mut writer) = match pipes {
            Ok(pipes) => pipes,
            Err(error) => {
                let _ = killer.kill();
                return Err(other(error));
            }
        };

        let (input, keys) = mpsc::channel::<Vec<u8>>();
        let pty = Arc::new(Pty {
            input,
            master: Mutex::new(Some(pair.master)),
            killer: Mutex::new(killer),
            window: Window::default(),
            ended: Mutex::new(false),
            reason: Mutex::new(None),
        });
        self.0.lock().unwrap().insert(id, pty.clone());

        thread::spawn(move || {
            for bytes in keys {
                if writer
                    .write_all(&bytes)
                    .and_then(|()| writer.flush())
                    .is_err()
                {
                    return;
                }
            }
        });

        let (drained, reader_done) = mpsc::channel::<()>();
        {
            let (pty, emit) = (pty.clone(), emit.clone());
            thread::spawn(move || {
                pump(reader, &pty.window, &pty.ended, id, &emit);
                let _ = drained.send(());
            });
        }

        let ptys = self.clone();
        thread::spawn(move || {
            let code = child.wait().ok().map(|status| status.exit_code());
            // Closing the terminal ends the reader on Windows; on Unix the
            // reader holds its own descriptor and reads what is left.
            pty.master.lock().unwrap().take();
            wait_for_the_last_output(&reader_done, &pty.window);
            ptys.0.lock().unwrap().remove(&id);
            let mut ended = pty.ended.lock().unwrap();
            *ended = true;
            pty.window.end();
            let reason = pty.reason.lock().unwrap().take();
            emit(Envelope::PtyExit { id, code, reason });
        });
        Ok(program)
    }

    /// Keystrokes for a terminal; an unknown id has just ended.
    pub fn write(&self, id: PtyId, bytes: Vec<u8>) {
        if let Some(pty) = self.get(id) {
            let _ = pty.input.send(bytes);
        }
    }

    pub fn resize(&self, id: PtyId, cols: u16, rows: u16) {
        let Some(pty) = self.get(id) else { return };
        let master = pty.master.lock().unwrap();
        if let Some(master) = master.as_ref() {
            let _ = master.resize(PtySize {
                rows: rows.max(1),
                cols: cols.max(1),
                pixel_width: 0,
                pixel_height: 0,
            });
        }
    }

    pub fn credit(&self, id: PtyId, bytes: u64) {
        if let Some(pty) = self.get(id) {
            pty.window.credit(bytes);
        }
    }

    /// Kills the terminal's process; its `PtyExit` follows.
    pub fn close(&self, id: PtyId) {
        if let Some(pty) = self.get(id) {
            // Output not yet read is dropped with the terminal.
            pty.window.end();
            pty.kill("the terminal was closed");
        }
    }

    /// Kills every terminal (the session is over).
    pub fn close_all(&self, reason: &str) {
        let open: Vec<Arc<Pty>> = self.0.lock().unwrap().values().cloned().collect();
        for pty in open {
            pty.window.end();
            pty.kill(reason);
        }
    }

    fn get(&self, id: PtyId) -> Option<Arc<Pty>> {
        self.0.lock().unwrap().get(&id).cloned()
    }
}

/// Waits for the reader to finish after the process ended: as long as output
/// still comes, or waits only for the client's credit (a slow client must not
/// lose the end of a long output); `DRAIN` of quiet gives up on it (a
/// background process holding the terminal). Ending the window (a close, or
/// the session ending) ends the reader, so this ends too.
fn wait_for_the_last_output(reader_done: &mpsc::Receiver<()>, window: &Window) {
    let mut seen = window.sent();
    while let Err(RecvTimeoutError::Timeout) = reader_done.recv_timeout(DRAIN) {
        let now = window.sent();
        if now == seen && !window.is_full() {
            return;
        }
        seen = now;
    }
}

/// Reads output in chunks while the window has room, until the terminal
/// ends or the reader does.
fn pump(mut reader: impl Read, window: &Window, ended: &Mutex<bool>, id: PtyId, emit: &Emit) {
    let mut buffer = vec![0u8; PTY_CHUNK];
    while let Some(room) = window.wait_for_room() {
        let room = (room as usize).min(PTY_CHUNK);
        let read = match reader.read(&mut buffer[..room]) {
            Ok(0) | Err(_) => return,
            Ok(read) => read,
        };
        let ended = ended.lock().unwrap();
        if *ended {
            return;
        }
        window.state.lock().unwrap().0 += read as u64;
        window.sent.fetch_add(read as u64, Ordering::SeqCst);
        emit(Envelope::PtyData {
            id,
            bytes: buffer[..read].to_vec(),
        });
        drop(ended);
    }
}

/// A bare program name found on `PATH`. ConPTY's `CreateProcessW` does not
/// search it (the agent runs on Windows only in tests); on Unix the command
/// builder does.
#[cfg(windows)]
fn on_path(program: &str) -> std::ffi::OsString {
    if program.contains(['/', '\\']) {
        return program.into();
    }
    std::env::var_os("PATH")
        .and_then(|path| {
            std::env::split_paths(&path)
                .map(|dir| dir.join(format!("{program}.exe")))
                .find(|candidate| candidate.is_file())
        })
        .map_or_else(|| program.into(), Into::into)
}

#[cfg(not(windows))]
fn on_path(program: &str) -> std::ffi::OsString {
    program.into()
}

/// The command a terminal runs, with the environment the app gives its own
/// terminals (no control endpoint: the app is not on this machine).
fn command(spec: &PtySpec, cwd: &str, home: Option<&str>) -> io::Result<(CommandBuilder, String)> {
    let (mut cmd, program) = match &spec.command {
        Some(argv) => {
            let program = argv.first().cloned().ok_or_else(|| {
                io::Error::new(io::ErrorKind::InvalidInput, "an empty terminal command")
            })?;
            let mut cmd = CommandBuilder::new(on_path(&program));
            cmd.args(&argv[1..]);
            (cmd, program)
        }
        None => login_shell(home),
    };
    cmd.cwd(cwd);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TERAX_TERMINAL", "1");
    if spec.blocks {
        cmd.env("TERAX_BLOCKS", "1");
    }
    let is_utf8 = |value: &str| {
        let value = value.to_ascii_uppercase();
        value.contains("UTF-8") || value.contains("UTF8")
    };
    let utf8 = ["LC_ALL", "LC_CTYPE", "LANG"]
        .iter()
        .any(|key| std::env::var(key).is_ok_and(|v| is_utf8(&v)));
    if !utf8 {
        cmd.env("LANG", "C.UTF-8");
    }
    for (key, value) in &spec.env {
        cmd.env(key, value);
    }
    Ok((cmd, program))
}

#[cfg(unix)]
fn login_shell(home: Option<&str>) -> (CommandBuilder, String) {
    let path = std::env::var("SHELL")
        .ok()
        .filter(|shell| !shell.is_empty())
        .unwrap_or_else(|| "/bin/sh".into());
    let mut cmd = CommandBuilder::new(&path);
    match home {
        Some(home) => {
            let zdotdir = std::env::var("ZDOTDIR").ok();
            let setup = integration::setup(&path, home, zdotdir.as_deref());
            match integration::write(&setup) {
                Ok(()) => setup.apply(&mut cmd),
                Err(error) => log::warn!("shell integration for {path} disabled: {error}"),
            }
        }
        None => log::warn!("shell integration for {path} disabled: no home directory"),
    }
    (cmd, path)
}

/// The agent runs on Windows only in tests; its shell has no integration.
#[cfg(windows)]
fn login_shell(_home: Option<&str>) -> (CommandBuilder, String) {
    let path = std::env::var("COMSPEC").unwrap_or_else(|_| "cmd.exe".into());
    (CommandBuilder::new(&path), path)
}

fn other(error: impl std::fmt::Display) -> io::Error {
    io::Error::other(error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::Instant;

    /// Output without end, as fast as it is read.
    struct Flood;

    impl Read for Flood {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            buffer.fill(b'x');
            Ok(buffer.len())
        }
    }

    fn settle(sent: &AtomicU64) -> u64 {
        let mut last = u64::MAX;
        let until = Instant::now() + Duration::from_secs(5);
        while Instant::now() < until {
            thread::sleep(Duration::from_millis(50));
            let now = sent.load(Ordering::SeqCst);
            if now == last {
                return now;
            }
            last = now;
        }
        panic!("the reader never stopped");
    }

    #[test]
    fn an_ended_terminal_waits_for_a_slow_client_but_not_for_a_quiet_one() {
        let (_done, reader_done) = mpsc::channel::<()>();
        // Quiet, with room: given up on after DRAIN.
        let started = Instant::now();
        wait_for_the_last_output(&reader_done, &Window::default());
        assert!(started.elapsed() < DRAIN * 2);

        // Waiting only for credit: still waited on, until the window ends.
        let window = Arc::new(Window::default());
        window.state.lock().unwrap().0 = PTY_WINDOW;
        let waiting = {
            let window = window.clone();
            thread::spawn(move || wait_for_the_last_output(&reader_done, &window))
        };
        thread::sleep(DRAIN + Duration::from_millis(700));
        assert!(
            !waiting.is_finished(),
            "gave up on output the client will read"
        );
        window.end();
        waiting.join().unwrap();
    }

    /// Output in reads of an odd size, as a Unix terminal gives it (never a
    /// multiple of the chunk).
    struct OddFlood;

    impl Read for OddFlood {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            let n = buffer.len().min(4095);
            buffer[..n].fill(b'y');
            Ok(n)
        }
    }

    #[test]
    fn reads_of_any_size_never_go_past_the_window() {
        let window = Arc::new(Window::default());
        let ended = Arc::new(Mutex::new(false));
        let sent = Arc::new(AtomicU64::new(0));
        let emit: Emit = {
            let sent = sent.clone();
            Arc::new(move |envelope| {
                let Envelope::PtyData { bytes, .. } = envelope else {
                    panic!("only data");
                };
                sent.fetch_add(bytes.len() as u64, Ordering::SeqCst);
            })
        };
        let pumping = {
            let (window, ended) = (window.clone(), ended.clone());
            thread::spawn(move || pump(OddFlood, &window, &ended, 7, &emit))
        };
        assert_eq!(
            settle(&sent),
            PTY_WINDOW,
            "exactly the window, never past it"
        );
        window.credit(10_000);
        assert_eq!(settle(&sent), PTY_WINDOW + 10_000);
        window.end();
        pumping.join().unwrap();
    }

    #[test]
    fn a_flood_stops_at_the_window_and_moves_on_with_credit() {
        let window = Arc::new(Window::default());
        let ended = Arc::new(Mutex::new(false));
        let sent = Arc::new(AtomicU64::new(0));
        let frames = Arc::new(AtomicU64::new(0));
        let emit: Emit = {
            let (sent, frames) = (sent.clone(), frames.clone());
            Arc::new(move |envelope| {
                let Envelope::PtyData { id: 7, bytes } = envelope else {
                    panic!("only data, for its own id");
                };
                assert!(bytes.len() <= PTY_CHUNK);
                sent.fetch_add(bytes.len() as u64, Ordering::SeqCst);
                frames.fetch_add(1, Ordering::SeqCst);
            })
        };
        let pumping = {
            let (window, ended) = (window.clone(), ended.clone());
            thread::spawn(move || pump(Flood, &window, &ended, 7, &emit))
        };
        assert_eq!(settle(&sent), PTY_WINDOW, "stops with a full window");
        assert_eq!(frames.load(Ordering::SeqCst), PTY_WINDOW / PTY_CHUNK as u64);
        window.credit(3 * PTY_CHUNK as u64);
        assert_eq!(settle(&sent), PTY_WINDOW + 3 * PTY_CHUNK as u64);
        // Ending wakes a reader waiting for room, and it sends no more.
        window.end();
        pumping.join().unwrap();
        assert_eq!(
            sent.load(Ordering::SeqCst),
            PTY_WINDOW + 3 * PTY_CHUNK as u64
        );
    }

    #[test]
    fn nothing_is_sent_after_the_exit() {
        let window = Window::default();
        let ended = Mutex::new(true);
        let emit: Emit = Arc::new(|envelope| panic!("sent {envelope:?} after the exit"));
        pump(Flood, &window, &ended, 1, &emit);
    }
}
