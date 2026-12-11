//! A terminal on a server: the agent's PTY (`terax-agent/src/pty.rs`) behind
//! portable-pty's traits, so the session pipeline (`session::run`: output
//! queue, replay, hub, handoff) is the one a local terminal has.
//!
//! The reader credits the agent for each chunk as it hands it on, so the
//! app's own backpressure (a reader blocked on a full output queue) reaches
//! the server. There is no local process: no pid, no job, no foreground
//! check. When the terminal ends for any reason but its own exit or a
//! close, the reader writes the reason into the terminal before it ends, so
//! a dropped connection says so where the user is looking.

use std::fmt;
use std::io::{self, Read, Write};
use std::sync::mpsc::Receiver;
use std::sync::{Arc, Condvar, Mutex};

use portable_pty::{Child, ChildKiller, ExitStatus, MasterPty, PtySize};
use terax_remote_protocol::client::{PtyEvent, RemoteWorkspace};
use terax_remote_protocol::message::{PtyId, PtySpec};
use terax_workspace_core::env::SshHost;

use super::session::{self, Host, Parts, Session};

/// What the agent says when the app closed the terminal itself.
const CLOSED: &str = "the terminal was closed";

/// The exit code of a server's terminal whose connection ended (no process
/// exits with it): the frontend keeps the pane and offers a new terminal
/// instead of closing it (`PTY_EXIT_CONNECTION_ENDED` in `pty-bridge.ts`).
pub const CONNECTION_ENDED_EXIT: i32 = -1001;

/// Opens a terminal on `server` in `cwd` (a server path the app has
/// authorized; `None` is the space's folder) and runs it like a local one.
pub(super) fn spawn(
    host: Host,
    size: PtySize,
    server: &SshHost,
    cwd: Option<String>,
    blocks: bool,
) -> Result<Arc<Session>, String> {
    let ws = crate::modules::remote::registry::global()
        .and_then(|registry| registry.workspace(server))
        .ok_or_else(|| crate::modules::remote::registry::not_connected(server).to_string())?;
    spawn_on(host, size, ws, server, cwd, blocks)
}

pub(super) fn spawn_on(
    host: Host,
    size: PtySize,
    ws: Arc<RemoteWorkspace>,
    server: &SshHost,
    cwd: Option<String>,
    blocks: bool,
) -> Result<Arc<Session>, String> {
    let (id, program, events) = ws
        .pty_open(PtySpec {
            cwd,
            cols: size.cols,
            rows: size.rows,
            command: None,
            env: Vec::new(),
            blocks,
        })
        .map_err(|e| e.to_string())?;
    session::run(
        host,
        size,
        None,
        parts(ws, id, events, Vec::new(), size, server.as_str(), program, false),
    )
}

/// A session over a terminal on the local host: a shell the host already
/// owns, joined from `after_seq` with `first` as the bytes before the live
/// stream. Dropping it detaches (`PtyDetach`), never closes the shell.
pub(crate) fn attach_host(
    host: Host,
    size: PtySize,
    ws: Arc<RemoteWorkspace>,
    id: PtyId,
    events: Receiver<PtyEvent>,
    first: Vec<u8>,
) -> Result<Arc<Session>, String> {
    session::run(
        host,
        size,
        None,
        parts(ws, id, events, first, size, "the terminal host", "a shell on the host".into(), true),
    )
}

/// What a server-side terminal's session is made of: the same pieces for a
/// server over SSH and for the local host. `detach` says what dropping the
/// session does: close the terminal (a server's) or leave it running (the
/// host's).
#[allow(clippy::too_many_arguments)]
pub(crate) fn parts(
    ws: Arc<RemoteWorkspace>,
    id: PtyId,
    events: Receiver<PtyEvent>,
    first: Vec<u8>,
    size: PtySize,
    label: &str,
    program: String,
    detach: bool,
) -> Parts {
    let exit = Arc::new(Exit::default());
    let terminal = Terminal { ws, id };
    Parts {
        master: Box::new(Master {
            terminal: terminal.clone(),
            size: Mutex::new(size),
        }),
        child: Box::new(RemoteChild {
            terminal: terminal.clone(),
            exit: exit.clone(),
            detach,
        }),
        reader: Box::new(Reader {
            terminal: terminal.clone(),
            events,
            pending: first,
            at: 0,
            exit,
            server: label.to_string(),
        }),
        writer: Box::new(Writer(terminal)),
        shell_program: program,
        native: None,
        // The two callers: a server's terminal (ours to close) and a host's
        // (a shell that outlives this app, so letting go detaches).
        hosted: detach,
    }
}

/// One terminal on one connection.
#[derive(Clone)]
struct Terminal {
    ws: Arc<RemoteWorkspace>,
    id: PtyId,
}

impl fmt::Debug for Terminal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "remote terminal {}", self.id)
    }
}

/// The exit code, once the reader has seen the terminal end.
#[derive(Default)]
struct Exit {
    code: Mutex<Option<u32>>,
    set: Condvar,
}

impl Exit {
    fn set(&self, code: u32) {
        self.code.lock().unwrap().get_or_insert(code);
        self.set.notify_all();
    }

    fn get(&self) -> Option<u32> {
        *self.code.lock().unwrap()
    }

    fn wait(&self) -> u32 {
        let mut code = self.code.lock().unwrap();
        loop {
            if let Some(code) = *code {
                return code;
            }
            code = self.set.wait(code).unwrap();
        }
    }
}

struct Reader {
    terminal: Terminal,
    events: Receiver<PtyEvent>,
    pending: Vec<u8>,
    at: usize,
    exit: Arc<Exit>,
    server: String,
}

impl Read for Reader {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        loop {
            if self.at < self.pending.len() {
                let n = buffer.len().min(self.pending.len() - self.at);
                buffer[..n].copy_from_slice(&self.pending[self.at..self.at + n]);
                self.at += n;
                return Ok(n);
            }
            if self.exit.get().is_some() {
                return Ok(0);
            }
            match self.events.recv() {
                Ok(PtyEvent::Data(bytes)) => {
                    let _ = self
                        .terminal
                        .ws
                        .pty_credit(self.terminal.id, bytes.len() as u64);
                    self.pending = bytes;
                    self.at = 0;
                }
                Ok(PtyEvent::Exit { code, reason }) => {
                    let (pending, code) = match reason.as_deref() {
                        None | Some(CLOSED) => (Vec::new(), code.unwrap_or(1)),
                        Some(_) => (
                            ended(&self.server).into_bytes(),
                            CONNECTION_ENDED_EXIT as u32,
                        ),
                    };
                    self.pending = pending;
                    self.at = 0;
                    self.exit.set(code);
                }
                // The client always sends an exit before it lets go.
                Err(_) => {
                    self.exit.set(CONNECTION_ENDED_EXIT as u32);
                    return Ok(0);
                }
            }
        }
    }
}

/// The line a terminal ends with when its server's connection did.
fn ended(server: &str) -> String {
    format!("\r\n\x1b[2m[the connection to {server} ended]\x1b[0m\r\n")
}

struct Writer(Terminal);

impl Write for Writer {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0.ws.pty_write(self.0.id, bytes)?;
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

struct Master {
    terminal: Terminal,
    size: Mutex<PtySize>,
}

impl MasterPty for Master {
    fn resize(&self, size: PtySize) -> Result<(), anyhow::Error> {
        self.terminal
            .ws
            .pty_resize(self.terminal.id, size.cols, size.rows)?;
        *self.size.lock().unwrap() = size;
        Ok(())
    }

    fn get_size(&self) -> Result<PtySize, anyhow::Error> {
        Ok(*self.size.lock().unwrap())
    }

    fn try_clone_reader(&self) -> Result<Box<dyn Read + Send>, anyhow::Error> {
        Err(anyhow::anyhow!("a server's terminal has one reader"))
    }

    fn take_writer(&self) -> Result<Box<dyn Write + Send>, anyhow::Error> {
        Err(anyhow::anyhow!("a server's terminal has one writer"))
    }

    #[cfg(unix)]
    fn process_group_leader(&self) -> Option<libc::pid_t> {
        None
    }

    #[cfg(unix)]
    fn as_raw_fd(&self) -> Option<std::os::unix::io::RawFd> {
        None
    }

    #[cfg(unix)]
    fn tty_name(&self) -> Option<std::path::PathBuf> {
        None
    }
}

#[derive(Debug)]
struct Killer(Terminal, bool);

impl ChildKiller for Killer {
    fn kill(&mut self) -> io::Result<()> {
        self.0.ws.pty_close(self.0.id)
    }

    fn clone_killer(&self) -> Box<dyn ChildKiller + Send + Sync> {
        Box::new(Killer(self.0.clone(), self.1))
    }
}

struct RemoteChild {
    terminal: Terminal,
    exit: Arc<Exit>,
    /// Leave the terminal running when this session goes away (the host's).
    detach: bool,
}

impl fmt::Debug for RemoteChild {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.terminal.fmt(f)
    }
}

impl ChildKiller for RemoteChild {
    fn kill(&mut self) -> io::Result<()> {
        self.terminal.ws.pty_close(self.terminal.id)
    }

    fn clone_killer(&self) -> Box<dyn ChildKiller + Send + Sync> {
        Box::new(Killer(self.terminal.clone(), self.detach))
    }
}

impl Child for RemoteChild {
    fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
        Ok(self.exit.get().map(ExitStatus::with_exit_code))
    }

    fn wait(&mut self) -> io::Result<ExitStatus> {
        Ok(ExitStatus::with_exit_code(self.exit.wait()))
    }

    fn process_id(&self) -> Option<u32> {
        None
    }

    #[cfg(windows)]
    fn as_raw_handle(&self) -> Option<std::os::windows::io::RawHandle> {
        None
    }
}

impl Drop for RemoteChild {
    /// A session that never started its waiter must not leave the terminal
    /// running on the server.
    fn drop(&mut self) {
        if self.exit.get().is_some() {
            return;
        }
        if self.detach {
            // The shell belongs to the host now: closing the app window, or
            // the app, is a detach. Only closing the tab kills the shell.
            let _ = self.terminal.ws.pty_detach(self.terminal.id);
        } else {
            let _ = self.terminal.ws.pty_close(self.terminal.id);
        }
    }
}

/// A server's terminal through the app's session, driven as the frontend
/// drives it (poll, acknowledge, write, resize). For the tests below and
/// the end-to-end test on a real server (`remote/e2e_tests.rs`).
#[cfg(test)]
pub(crate) mod probe {
    use std::time::{Duration, Instant};

    use super::*;
    use crate::modules::pty::hub::Hub;
    use crate::modules::pty::session_tests::testing::{host, Frontend};
    use crate::modules::pty::wire::Ack;

    pub(crate) struct Probe {
        _hub: Hub,
        pub(crate) session: Arc<Session>,
        frontend: Frontend,
        id: u32,
        acks: Vec<Ack>,
    }

    impl Probe {
        /// Opens a terminal on `server` (connected in the app-wide
        /// registry) in `cwd`, at 80x24.
        pub(crate) fn open(server: &SshHost, cwd: Option<String>, id: u32) -> Self {
            let ws = crate::modules::remote::registry::global()
                .and_then(|registry| registry.workspace(server))
                .expect("the server is connected");
            Self::open_on(ws, server, cwd, id)
        }

        pub(crate) fn open_on(
            ws: Arc<RemoteWorkspace>,
            server: &SshHost,
            cwd: Option<String>,
            id: u32,
        ) -> Self {
            let hub = Hub::new();
            let frontend = Frontend::open(&hub, "main");
            let (host, _reaped) = host(id, &hub);
            let size = PtySize {
                rows: 24,
                cols: 80,
                pixel_width: 0,
                pixel_height: 0,
            };
            let session = spawn_on(host, size, ws, server, cwd, false).unwrap();
            Self {
                _hub: hub,
                session,
                frontend,
                id,
                acks: vec![Ack { id, bytes: 0 }],
            }
        }

        pub(crate) fn write(&self, text: &str) {
            let bytes = text.as_bytes().to_vec();
            tauri::async_runtime::block_on(self.session.write(bytes)).unwrap();
        }

        pub(crate) fn resize(&self, cols: u16, rows: u16) {
            self.session
                .resize(PtySize {
                    rows,
                    cols,
                    pixel_width: 0,
                    pixel_height: 0,
                })
                .unwrap();
        }

        /// Everything the terminal has shown.
        pub(crate) fn output(&self) -> String {
            String::from_utf8_lossy(&self.frontend.received).into_owned()
        }

        /// Polls, acknowledging what arrived, until `done` sees the output.
        pub(crate) fn read_until(&mut self, done: impl Fn(&str) -> bool) -> String {
            let until = Instant::now() + Duration::from_secs(60);
            loop {
                let out = self.output();
                if done(&out) {
                    return out;
                }
                assert!(Instant::now() < until, "timed out; so far: {out:?}");
                assert!(self.frontend.exit.is_none(), "exited; so far: {out:?}");
                self.poll();
            }
        }

        /// Polls until the terminal exits; its exit code.
        pub(crate) fn wait_exit(&mut self) -> i32 {
            let until = Instant::now() + Duration::from_secs(60);
            while self.frontend.exit.is_none() {
                assert!(
                    Instant::now() < until,
                    "no exit; so far: {:?}",
                    self.output()
                );
                self.poll();
            }
            self.frontend.exit.unwrap()
        }

        fn poll(&mut self) {
            self.frontend
                .poll_once(self.id, std::mem::take(&mut self.acks));
            let end = self.frontend.received.len() as u64;
            if end > self.frontend.acked {
                self.frontend.acked = end;
                self.acks.push(Ack {
                    id: self.id,
                    bytes: end,
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::probe::Probe;
    use super::*;
    use crate::modules::pty::hub::Hub;
    use crate::modules::pty::replay::ReplayEvent;
    use crate::modules::pty::session_tests::testing::host;
    use crate::modules::remote::testing::{connected, global_connector};
    use crate::modules::workspace::{WorkspaceEnv, WorkspaceRegistry};
    use std::time::{Duration, Instant};
    use terax_remote_protocol::message::{PtyEvent as WireEvent, PtySpec};
    use terax_workspace_core::host::HostWorkspace;
    use terax_workspace_core::workspace::Workspace;

    #[cfg(windows)]
    const MARKER: &str = "echo marker-%TERAX_TERMINAL%\r";
    #[cfg(unix)]
    const MARKER: &str = "echo marker-$TERAX_TERMINAL\r";
    #[cfg(windows)]
    const SIZE: (&str, &[&str]) = ("mode con\r", &["133", "41"]);
    #[cfg(unix)]
    const SIZE: (&str, &[&str]) = ("stty size\r", &["41 133"]);

    struct Server {
        name: SshHost,
        ws: Arc<RemoteWorkspace>,
        root: String,
        _dir: tempfile::TempDir,
    }

    fn server(name: &str) -> Server {
        let name = connected(name);
        let dir = tempfile::tempdir().unwrap();
        let base = dir.path().to_string_lossy().replace('\\', "/");
        let env = WorkspaceEnv::Ssh { host: name.clone() };
        let root = WorkspaceRegistry::default()
            .authorize_in(&env, &base)
            .unwrap();
        let ws = crate::modules::remote::registry::global()
            .and_then(|registry| registry.workspace(&name))
            .unwrap();
        Server {
            name,
            ws,
            root,
            _dir: dir,
        }
    }

    fn open(server: &Server, id: u32) -> Probe {
        Probe::open_on(
            server.ws.clone(),
            &server.name,
            Some(server.root.clone()),
            id,
        )
    }

    #[test]
    #[cfg_attr(
        target_os = "macos",
        ignore = "the agent runs on Linux servers and refuses macOS"
    )]
    fn a_server_terminal_runs_through_the_apps_session() {
        let server = server("pty-session");
        let mut terminal = open(&server, 1);
        assert_eq!(terminal.session.shell_pid, 0, "no process on this machine");
        let leaf = server.root.rsplit('/').next().unwrap().to_string();
        terminal.write(MARKER);
        terminal.read_until(|out| out.contains("marker-1") && out.contains(&leaf));

        terminal.resize(133, 41);
        terminal.write(SIZE.0);
        terminal.read_until(|out| SIZE.1.iter().all(|s| out.contains(s)));

        terminal.write("exit 6\r");
        assert_eq!(terminal.wait_exit(), 6);
    }

    #[test]
    fn a_dropped_connection_ends_the_terminal_and_says_so() {
        let server = server("pty-drop");
        let mut terminal = open(&server, 2);
        terminal.write(MARKER);
        terminal.read_until(|out| out.contains("marker-1"));

        global_connector().cut(&server.name);
        assert_eq!(terminal.wait_exit(), CONNECTION_ENDED_EXIT);
        let out = terminal.output();
        assert!(
            out.contains("[the connection to pty-drop ended]"),
            "{out:?}"
        );
    }

    #[test]
    fn closing_the_session_ends_the_terminal_on_the_server() {
        let server = server("pty-close");
        let mut terminal = open(&server, 3);
        terminal.write(MARKER);
        terminal.read_until(|out| out.contains("marker-1"));
        terminal.session.killer.lock().unwrap().kill().unwrap();
        assert_ne!(terminal.wait_exit(), CONNECTION_ENDED_EXIT);
        let out = terminal.output();
        assert!(
            !out.contains("connection"),
            "a close is not a drop: {out:?}"
        );
        // The connection is untouched.
        assert!(server.ws.metadata(&server.root).is_ok());
    }

    /// The real agent in host mode, served in-process over pipes: the same
    /// code `terax-agent host` runs, with no socket and no second process.
    #[cfg(unix)]
    fn hosted() -> Arc<RemoteWorkspace> {
        let (client_read, agent_write) = std::io::pipe().unwrap();
        let (agent_read, client_write) = std::io::pipe().unwrap();
        std::thread::spawn(move || {
            let workspace: Arc<dyn Workspace> = Arc::new(HostWorkspace::new(WorkspaceEnv::Local));
            let _ = terax_agent::serve::serve(
                agent_read,
                agent_write,
                workspace,
                terax_agent::serve::Options {
                    version: "test".into(),
                    workers: 2,
                    home: None,
                    host_mode: true,
                },
            );
        });
        Arc::new(
            RemoteWorkspace::connect(
                client_read,
                client_write,
                WorkspaceEnv::Local,
                vec!["/".into()],
                terax_remote_protocol::client::Options::default(),
            )
            .unwrap(),
        )
    }

    #[cfg(unix)]
    fn open_in_host(ws: &Arc<RemoteWorkspace>, command: &str) -> PtyId {
        let (id, _program, _events) = ws
            .pty_open(PtySpec {
                cwd: Some("/".into()),
                cols: 80,
                rows: 24,
                command: Some(vec![
                    "/bin/sh".into(),
                    "-c".into(),
                    command.into(),
                ]),
                env: Vec::new(),
                blocks: false,
            })
            .unwrap();
        id
    }

    /// The bytes the host retains for `id`, once it has any (the reader and
    /// the open are not ordered with each other).
    #[cfg(unix)]
    fn wait_for_snapshot(ws: &Arc<RemoteWorkspace>, id: PtyId) -> Vec<u8> {
        let until = Instant::now() + Duration::from_secs(30);
        loop {
            let snapshot = ws.pty_attach(id, 0).unwrap();
            let bytes: Vec<u8> = snapshot
                .events
                .iter()
                .filter_map(|event| match event {
                    WireEvent::Output { bytes } => Some(bytes.clone()),
                    _ => None,
                })
                .collect::<Vec<Vec<u8>>>()
                .concat();
            if !bytes.is_empty() {
                return bytes;
            }
            assert!(
                Instant::now() < until,
                "the host never recorded the shell's output"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// Joins a shell the host holds, the way `hosted::attach` does at boot:
    /// its replay first, then the live stream. No resume line: the shell is
    /// the same process it always was.
    #[cfg(unix)]
    fn attach(ws: &Arc<RemoteWorkspace>, id: PtyId, hub: &Hub) -> Arc<Session> {
        let (host, _reaped) = host(crate::modules::pty::hosted::app_id(id).unwrap(), hub);
        let events = ws.pty_attach_events(id).unwrap();
        let snapshot = ws.pty_attach(id, 0).unwrap();
        let first: Vec<u8> = snapshot
            .events
            .iter()
            .filter_map(|event| match event {
                WireEvent::Output { bytes } => Some(bytes.clone()),
                _ => None,
            })
            .collect::<Vec<Vec<u8>>>()
            .concat();
        let _ = ws.pty_credit(id, first.len() as u64);
        let size = PtySize {
            cols: snapshot.cols,
            rows: snapshot.rows,
            pixel_width: 0,
            pixel_height: 0,
        };
        attach_host(host, size, ws.clone(), id, events, first).unwrap()
    }

    #[cfg(unix)]
    fn wait_for_exit(ws: &Arc<RemoteWorkspace>, id: PtyId) {
        let until = Instant::now() + Duration::from_secs(30);
        loop {
            let exited = ws
                .host_list()
                .unwrap()
                .iter()
                .find(|shell| shell.id == id)
                .is_none_or(|shell| shell.exit.is_some());
            if exited {
                return;
            }
            assert!(Instant::now() < until, "terminal {id} never ended");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[cfg(unix)]
    #[test]
    fn an_attached_hosted_shell_replays_through_the_apps_session() {
        let ws = hosted();
        let id = open_in_host(&ws, "printf 'hello-from-host\\n'; sleep 30");
        let first = wait_for_snapshot(&ws, id);
        assert!(String::from_utf8_lossy(&first).contains("hello-from-host"));

        let hub = Hub::new();
        let session = attach(&ws, id, &hub);
        assert!(!session.is_detached());
        // The reader thread (not this one) moves the replay into the app's log.
        let until = Instant::now() + Duration::from_secs(10);
        let mut text = String::new();
        while !text.contains("hello-from-host") {
            text = session
                .replay_snapshot()
                .events
                .iter()
                .filter_map(|event| match event {
                    ReplayEvent::Output { bytes } => {
                        Some(String::from_utf8_lossy(bytes).into_owned())
                    }
                    _ => None,
                })
                .collect();
            assert!(
                Instant::now() < until,
                "the app's log begins with the host's replay: {text:?}"
            );
            std::thread::sleep(Duration::from_millis(10));
        }
        session.end().unwrap();
        session::drop_session(session);
        wait_for_exit(&ws, id);
    }

    #[cfg(unix)]
    #[test]
    fn quitting_lets_a_hosted_shell_run_on() {
        let ws = hosted();
        let id = open_in_host(&ws, "sleep 30");
        let hub = Hub::new();
        let session = attach(&ws, id, &hub);
        assert!(session.is_hosted(), "a host's shell outlives the app");

        // What `detach_every_shell` does on `RunEvent::Exit`.
        session.detach();
        session.end().unwrap();
        session::drop_session(session);

        let shells = ws.host_list().unwrap();
        let shell = shells
            .iter()
            .find(|shell| shell.id == id)
            .expect("the host still holds the shell after the app quit");
        assert!(
            shell.exit.is_none(),
            "quitting must not end a shell the host owns"
        );
        ws.pty_close(id).unwrap();
        wait_for_exit(&ws, id);
    }

    /// Closing main's window runs its `Destroyed` hook before `RunEvent::Exit`
    /// gets a turn: the hook reaps the label's shells as an app shutdown. That
    /// must let go of a hosted shell, not end it, or quitting never reaches
    /// `detach_every_shell` with a shell left to detach.
    #[cfg(unix)]
    #[test]
    fn closing_mains_window_detaches_a_hosted_shell_instead_of_ending_it() {
        let ws = hosted();
        let id = open_in_host(&ws, "sleep 30");
        let hub = Hub::new();
        let session = attach(&ws, id, &hub);
        let state = crate::modules::pty::PtyState::default();
        let pty_id = crate::modules::pty::hosted::app_id(id).unwrap();
        assert!(state.insert_new(pty_id, session.clone()).is_ok());

        // What `lib.rs` does on `WindowEvent::Destroyed` for "main".
        crate::modules::pty::cleanup_webview(
            &state,
            "main",
            crate::modules::pty::CleanupReason::AppShutdown,
        );

        assert!(
            state.sessions.read().unwrap().is_empty(),
            "the app let go of the shell"
        );
        assert!(
            session.is_detached(),
            "quitting lets go; it does not end the host's shell"
        );
        let shell = ws
            .host_list()
            .unwrap()
            .into_iter()
            .find(|shell| shell.id == id)
            .expect("the host still holds the shell after main closed");
        assert!(
            shell.exit.is_none(),
            "closing main must not end a shell the host owns"
        );

        ws.pty_close(id).unwrap();
        wait_for_exit(&ws, id);
    }

    /// The live-check scenario: terminals opened in-process before the host
    /// was turned on (ids 1..) must not be overwritten by the host's own ids
    /// (also minted from 1). Both answer `pty_write`, the in-process one is
    /// still registered afterwards, and the hosted id is above 2^31.
    #[cfg(unix)]
    #[test]
    fn a_hosted_terminal_never_takes_an_in_process_terminals_id() {
        let ws = hosted();
        let state = Arc::new(crate::modules::pty::PtyState::default());
        // In-process terminal id 1 (the pre-host one in the journal).
        let local = crate::modules::pty::tests::open_in_pane_for_test(&state, 1, "main", None);
        // The host's first shell: wire id 1, but keyed at 2^30 and up in the app.
        let wire = open_in_host(&ws, "sleep 30");
        let app_id = crate::modules::pty::hosted::app_id(wire).unwrap();
        assert!(app_id >= 1 << 30, "hosted id lives in its own range: {app_id}");
        let hub = Hub::new();
        let remote_session = attach(&ws, wire, &hub);
        assert!(state.insert_new(app_id, remote_session.clone()).is_ok());
        assert!(
            Arc::ptr_eq(&state.sessions.read().unwrap()[&1], &local),
            "the in-process terminal still owns id 1"
        );
        assert!(state.sessions.read().unwrap().contains_key(&app_id));
        // Both answer a write, the way `pty_write` drives them.
        for session in [&local, &remote_session] {
            tauri::async_runtime::block_on(session.write(b"echo ok\n".to_vec())).unwrap();
        }
        local.end().unwrap();
        session::drop_session(local);
        remote_session.end().unwrap();
        session::drop_session(remote_session);
        wait_for_exit(&ws, wire);
    }

    /// An id below the hosted range is not a host shell: `hosted::attach`
    /// refuses it without touching the in-process terminal that owns it.
    #[cfg(unix)]
    #[test]
    fn attach_never_binds_an_in_process_id() {
        let state = Arc::new(crate::modules::pty::PtyState::default());
        let local = crate::modules::pty::tests::open_in_pane_for_test(&state, 1, "main", None);
        let refused = crate::modules::pty::hosted::attach(&state, "main", 1);
        assert!(refused.is_err(), "an in-process id names no host shell");
        assert!(
            Arc::ptr_eq(&state.sessions.read().unwrap()[&1], &local),
            "the in-process terminal is untouched"
        );
        local.end().unwrap();
        session::drop_session(local);
    }

    /// Viewing a hosted terminal this app already shows again is a no-op:
    /// the session under its app id is the one it stays.
    #[cfg(unix)]
    #[test]
    fn attach_of_an_attached_hosted_id_is_a_no_op() {
        let ws = hosted();
        let state = Arc::new(crate::modules::pty::PtyState::default());
        let wire = open_in_host(&ws, "sleep 30");
        let app_id = crate::modules::pty::hosted::app_id(wire).unwrap();
        let hub = Hub::new();
        let remote_session = attach(&ws, wire, &hub);
        assert!(state.insert_new(app_id, remote_session.clone()).is_ok());
        let joined = crate::modules::pty::hosted::attach(&state, "main", app_id);
        assert!(joined.is_ok(), "already showing it: {joined:?}");
        assert!(
            Arc::ptr_eq(&state.sessions.read().unwrap()[&app_id], &remote_session),
            "the same session stays registered under the app id"
        );
        remote_session.end().unwrap();
        session::drop_session(remote_session);
        wait_for_exit(&ws, wire);
    }

    #[cfg(unix)]
    #[test]
    fn closing_a_hosted_tab_ends_its_shell() {
        let ws = hosted();
        let id = open_in_host(&ws, "sleep 30");
        let hub = Hub::new();
        let session = attach(&ws, id, &hub);

        // What `close_session` does for a closed tab: end it, do not detach.
        session.end().unwrap();
        session::drop_session(session);
        wait_for_exit(&ws, id);
    }
}
