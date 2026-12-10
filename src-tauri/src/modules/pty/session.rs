use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::thread;
use std::time::{Duration, Instant};

use portable_pty::{native_pty_system, Child, ChildKiller, CommandBuilder, MasterPty, PtySize};
use tokio::sync::{mpsc, oneshot, watch};

use super::agent_detect::{
    AgentDetector, AgentLink, AgentSignal, Signal, TerminalNotificationEvent, Transition,
};
use super::attachment::{AttachToken, Attachment, LeaseEpoch};
use super::da_filter::DaFilter;
use super::hub::{Command, Hub};
use super::presentation::PresentationClass;
use super::queue::{OutputQueue, QueueDiagnostics};
use super::replay::ReplayLog;
use super::shell_init;
use super::terminal_colors::{ColorState, TerminalColors};
use crate::modules::workspace::WorkspaceEnv;

pub(super) const AGENT_EVENT: &str = "terax:agent-signal";
pub(super) const NOTIFICATION_EVENT: &str = "terax:terminal-notification";

const READ_BUF: usize = 16 * 1024;
const EXIT_ACK_TIMEOUT: Duration = Duration::from_secs(30);
/// Writes queued ahead of the writer thread; a full queue applies async
/// backpressure to `pty_write` instead of growing without bound.
const INPUT_QUEUE: usize = 64;
// Three small threads per PTY: keep their stacks small. The reader calls
// Tauri's event emit, so it keeps a little more than the others.
const READER_STACK: usize = 256 * 1024;
const WRITER_STACK: usize = 128 * 1024;
const WAITER_STACK: usize = 256 * 1024;

/// What the running app hears from a terminal. The engine reports through
/// this and never touches Tauri, so it can move to a crate of its own.
pub trait PtyEvents: Send + Sync {
    /// An agent detector transition, in the legacy signal form.
    fn signal(&self, signal: AgentSignal);
    /// A bell or OSC notification from a program that is not a known agent.
    fn notify(&self, event: TerminalNotificationEvent);
    /// The terminal's title, cwd or agent changed.
    fn facts_changed(&self);
    /// The session ended and its frame was delivered.
    fn reaped(&self, id: u32);
    /// The agent that armed this shell ran to its end in live output (the
    /// shell's own `133;D`), so its conversation is over. Never called when
    /// the shell itself ends: an app quit looks exactly like that.
    fn agent_exited(&self, _id: u32) {}
}

struct InputMessage {
    bytes: Vec<u8>,
    /// Receives the write result; absent for fire-and-forget terminal replies.
    done: Option<oneshot::Sender<Result<(), String>>>,
}

/// What a remote viewer applies to a fresh model on (re)connect.
pub(crate) struct ReplaySnapshot {
    pub events: Vec<super::replay::ReplayEvent>,
    /// Sequence after the last retained event; the stream resumes there.
    pub sequence: u64,
    pub cols: u16,
    pub rows: u16,
    /// Older output was evicted; the snapshot is the newest window only.
    pub truncated: bool,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct OutputDiagnostics {
    shell_pid: u32,
    #[serde(flatten)]
    queue: QueueDiagnostics,
}

pub struct Session {
    /// This machine's PTY reader; a server's terminal has none.
    #[cfg(unix)]
    reader_control: Option<Arc<super::unix_reader::ReaderControl>>,
    // Drop the Windows job before pipe handles. The waiter retains the master
    // and closes ConPTY while the reader drains the final output through EOF.
    #[cfg(windows)]
    _job: Option<crate::modules::proc::job::ProcessJob>,
    /// PID of the shell process. 0 means unknown; callers must skip checks when 0.
    pub shell_pid: u32,
    pub shell_program: String,
    /// Frontend pane (leaf) this terminal belongs to, when it reported one.
    pub pane_id: Option<u32>,
    /// Agent state shared with the control server's structured hooks.
    pub link: Arc<AgentLink>,
    /// The terminal's title, cwd and agent, for the monitor's tab list.
    pub facts: Arc<super::facts::TerminalFacts>,
    /// One active window attachment and its writer lease.
    pub(super) attachment: RwLock<Attachment>,
    /// Ordered record of everything the terminal emitted, so a new window can
    /// rebuild its view without the process restarting.
    pub(super) replay: Arc<Mutex<ReplayLog>>,
    /// Bumped after every replay change and once more at exit, so a remote
    /// viewer waits on a notification instead of polling the log.
    pub(super) replay_watch: watch::Sender<u64>,
    /// Set by the waiter thread once the child exited; `None` while it runs.
    pub(super) exit_code: Arc<Mutex<Option<i32>>>,
    pub killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    /// Feeds the per-session writer thread, which keeps input ordered and off
    /// every async worker.
    input: mpsc::Sender<InputMessage>,
    pub master: Arc<Mutex<Option<Box<dyn MasterPty + Send>>>>,
    output: Arc<OutputQueue>,
    /// What the reader answers colour queries from.
    colors: Arc<ColorState>,
    // Set only after output drains, so registration cannot reap a live queue.
    pub(super) finished: Arc<AtomicBool>,
}

#[allow(dead_code)]
impl Session {
    pub(super) fn host(&self) -> Arc<str> {
        self.attachment.read().unwrap().host()
    }

    pub(super) fn authorizes(&self, host: &str, token: AttachToken, epoch: LeaseEpoch) -> bool {
        self.attachment
            .read()
            .unwrap()
            .authorizes(host, token, epoch)
    }

    pub(super) fn replace_attachment(&self, attachment: Attachment) {
        *self.attachment.write().unwrap() = attachment;
    }

    pub(super) fn attachment_token(&self) -> AttachToken {
        self.attachment.read().unwrap().token()
    }

    #[cfg(test)]
    pub(super) fn attachment_token_for_test(&self) -> AttachToken {
        self.attachment_token()
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.output.close();
        #[cfg(unix)]
        if let Some(control) = &self.reader_control {
            control.cancel();
        }
        // If the session Arc is dropped without an explicit pty_close (e.g.
        // frontend disconnected, window crashed, dev HMR), the reader/waiter
        // threads would otherwise stay alive forever holding the child. Kill
        // the child here so the reader hits EOF and the threads unwind.
        if let Ok(mut k) = self.killer.lock() {
            let _ = k.kill();
        }
    }
}

impl Session {
    pub(super) fn diagnostics(&self) -> OutputDiagnostics {
        OutputDiagnostics {
            shell_pid: self.shell_pid,
            queue: self.output.diagnostics(),
        }
    }

    #[cfg(all(test, unix))]
    pub(super) fn queue_closed(&self) -> bool {
        self.output.is_closed()
    }

    pub(super) fn close_output(&self) {
        self.output.close();
        #[cfg(unix)]
        if let Some(control) = &self.reader_control {
            control.cancel();
        }
    }

    /// Installs the theme colour queries are answered from. A program that
    /// asked for scheme change reports (`CSI ? 2031 h`) hears about a flip at
    /// once, in order with every other terminal reply.
    pub(super) fn set_colors(&self, colors: TerminalColors) {
        if let Some(scheme) = self.colors.update(colors) {
            let queued = self.input.try_send(InputMessage {
                bytes: scheme.report().to_vec(),
                done: None,
            });
            if queued.is_err() {
                log::debug!("pty colour scheme report dropped: input queue is full");
            }
        }
    }

    pub(super) fn resize(&self, size: PtySize) -> Result<(), String> {
        let master = self.master.lock().unwrap();
        // A view re-asserting the size the shell already has (a focused
        // desktop pane) changes nothing, so it adds nothing to the replay.
        if master.is_some() && self.replay.lock().unwrap().size() == (size.cols, size.rows) {
            return Ok(());
        }
        let result = master
            .as_ref()
            .ok_or("PTY has exited")?
            .resize(size)
            .map_err(|e| e.to_string());
        if result.is_ok() {
            let seq = self
                .replay
                .lock()
                .unwrap()
                .push_resize(size.cols, size.rows);
            if let Ok(seq) = seq {
                let _ = self.replay_watch.send(seq);
            }
        }
        result
    }

    /// Playhead for a viewer that wakes on [`Self::subscribe_replay`].
    pub(crate) fn subscribe_replay(&self) -> watch::Receiver<u64> {
        self.replay_watch.subscribe()
    }

    /// Everything retained plus where live output resumes, for a remote
    /// viewer's first frame. `truncated` says older output was evicted.
    pub(crate) fn replay_snapshot(&self) -> ReplaySnapshot {
        let replay = self.replay.lock().unwrap();
        let (cols, rows) = replay.size();
        ReplaySnapshot {
            events: replay.replay_all().unwrap_or_default(),
            sequence: replay.sequence(),
            cols,
            rows,
            truncated: !replay.is_complete(),
        }
    }

    /// Events after `checkpoint`, for a viewer resuming a dropped stream.
    pub(crate) fn replay_after(
        &self,
        checkpoint: u64,
    ) -> Result<Vec<super::replay::ReplayEvent>, super::replay::ReplayError> {
        self.replay.lock().unwrap().replay_after(checkpoint)
    }

    #[cfg(all(test, unix))]
    pub(crate) fn replay_sequence(&self) -> u64 {
        self.replay.lock().unwrap().sequence()
    }

    /// The child's exit code, once the waiter has set it.
    pub(crate) fn exit_status(&self) -> Option<i32> {
        *self.exit_code.lock().unwrap()
    }

    /// The theme the desktop last pushed, so a remote model can draw the way
    /// this terminal does.
    pub(crate) fn theme(&self) -> Option<super::terminal_colors::TerminalColors> {
        self.colors.snapshot()
    }

    /// A browser device with the input grant fits this shell to its screen.
    /// Like typing it takes no lease: one shell has one size and the last
    /// resizer (desktop view or browser) wins.
    pub(crate) fn resize_remote(&self, cols: u16, rows: u16) -> Result<(), String> {
        self.resize(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
    }

    /// Remote input shares the ordered writer queue with the desktop's own
    /// keystrokes but never needs the attachment lease: it takes no lease.
    pub(crate) async fn write_remote(&self, bytes: Vec<u8>) -> Result<(), String> {
        self.write(bytes).await
    }

    /// The retained history plus the stream offset live output resumes at, for
    /// a window that rebuilds this terminal from scratch. The output queue is
    /// rebased to that offset under the replay lock, so nothing the snapshot
    /// holds is delivered again and nothing after it is lost.
    pub(super) fn snapshot_history(
        &self,
    ) -> Result<(Vec<super::replay::ReplayEvent>, u64), super::replay::ReplayError> {
        let replay = self.replay.lock().unwrap();
        let events = replay.replay_all()?;
        let offset = replay.output_bytes();
        self.output.rebase(offset);
        Ok((events, offset))
    }

    pub(super) fn size(&self) -> (u16, u16) {
        self.replay.lock().unwrap().size()
    }

    /// Queues `bytes` for the writer thread and resolves with the result of
    /// the actual pipe write, so callers still see real I/O errors in order.
    pub(super) async fn write(&self, bytes: Vec<u8>) -> Result<(), String> {
        let (done, result) = oneshot::channel();
        self.input
            .send(InputMessage {
                bytes,
                done: Some(done),
            })
            .await
            .map_err(|_| "PTY input is closed".to_string())?;
        result
            .await
            .map_err(|_| "PTY input is closed".to_string())?
    }
}

// Serializes ConPTY create and close: overlapping pseudoconsole lifecycle
// calls corrupt the new console so its shell never pumps output (issue #356).
// Holders must not wait on anything that depends on the frontend: every
// terminal opened or closed meanwhile waits behind them.
#[cfg(windows)]
static CONPTY_LIFECYCLE_LOCK: Mutex<()> = Mutex::new(());

/// A panic inside a lifecycle call must not make every later terminal panic.
#[cfg(any(windows, test))]
fn lock_lifecycle(lock: &Mutex<()>) -> std::sync::MutexGuard<'_, ()> {
    lock.lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

pub(super) fn drop_session(session: Arc<Session>) {
    #[cfg(windows)]
    let _guard = lock_lifecycle(&CONPTY_LIFECYCLE_LOCK);
    drop(session);
}

/// What conhost can still hold when its console is closed is a final frame or
/// two; a megabyte of headroom is far more than that.
#[cfg(any(windows, test))]
const CLOSE_OVERDRAFT: usize = 1024 * 1024;

/// Runs `close`, the drop of the ConPTY handle, under the lifecycle lock.
///
/// Closing a pseudoconsole blocks until conhost has written everything it
/// holds into the output pipe and the reader has taken it. A reader that is
/// waiting for credit (the frontend has not caught up on a backlog) would keep
/// `close`, and with it the lock that every `pty_open` needs, waiting for the
/// frontend for as long as the 30 second drain deadline. So the reader is made
/// unable to block on credit first, outside the lock; the lock then covers
/// only the close, which was its purpose.
#[cfg(any(windows, test))]
fn close_pseudoconsole(output: &OutputQueue, lifecycle: &Mutex<()>, close: impl FnOnce()) {
    output.allow_overdraft(CLOSE_OVERDRAFT);
    let _guard = lock_lifecycle(lifecycle);
    close();
}

struct ChildKillGuard {
    killer: Option<Box<dyn ChildKiller + Send + Sync>>,
}

impl ChildKillGuard {
    fn new(killer: Box<dyn ChildKiller + Send + Sync>) -> Self {
        Self {
            killer: Some(killer),
        }
    }

    fn disarm(&mut self) {
        self.killer = None;
    }
}

impl Drop for ChildKillGuard {
    fn drop(&mut self) {
        if let Some(mut k) = self.killer.take() {
            let _ = k.kill();
        }
    }
}

/// Everything a PTY needs from the host that is not the shell itself.
pub(super) struct Host {
    pub id: u32,
    pub token: AttachToken,
    pub owner: Arc<str>,
    pub hub: Hub,
    pub class: PresentationClass,
    /// Everything the app hears from this terminal (an app event in
    /// production, a recorder in tests).
    pub events: Arc<dyn PtyEvents>,
    pub pane_id: Option<u32>,
    pub link: Arc<AgentLink>,
    /// The terminal's title, cwd and agent, for the monitor's tab list.
    pub facts: Arc<super::facts::TerminalFacts>,
    /// The theme colour queries are answered from; unknown until pushed.
    pub colors: Option<TerminalColors>,
}

/// Forgets the stored session only when the resume line reached the shell. A
/// line dropped by a full input queue leaves the session stored, so the next
/// start tries again instead of opening a plain shell for a live conversation.
fn forget_after_send(sent: bool, forget: &(dyn Fn() + Send + Sync)) {
    if sent {
        forget();
    }
}

/// A command typed into a fresh shell once it draws its first prompt (a
/// restored pane's agent resume), and what to do once it was typed.
pub struct ResumeLine {
    pub line: String,
    /// Runs after the line is written: the store forgets the session, so a
    /// crash loop cannot type it twice.
    pub written: Arc<dyn Fn() + Send + Sync>,
}

#[allow(clippy::too_many_arguments)]
pub fn spawn(
    id: u32,
    token: AttachToken,
    events: Arc<dyn PtyEvents>,
    owner: Arc<str>,
    hub: Hub,
    class: PresentationClass,
    cols: u16,
    rows: u16,
    cwd: Option<String>,
    workspace: WorkspaceEnv,
    blocks: bool,
    shell: Option<String>,
    control: Option<crate::modules::control::ShellControlEnv>,
    colors: Option<TerminalColors>,
    pane_id: Option<u32>,
    resume: Option<ResumeLine>,
) -> Result<Arc<Session>, String> {
    let host = Host {
        id,
        token,
        owner,
        hub,
        class,
        events,
        pane_id,
        link: AgentLink::new(),
        facts: Arc::new(super::facts::TerminalFacts::default()),
        colors,
    };
    let size = PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    };
    // A server's terminal is its agent's; the shell and its integration are
    // the server's own.
    if let WorkspaceEnv::Ssh { host: server } = &workspace {
        return super::remote::spawn(host, size, server, cwd, blocks);
    }
    spawn_with_resume(host, size, move || {
        shell_init::build_command(cwd, workspace, blocks, shell, control)
    }, resume)
}

/// A terminal's pieces, from this machine's PTY or a server's
/// (`remote.rs`), run by the same pipeline.
pub(super) struct Parts {
    pub master: Box<dyn MasterPty + Send>,
    pub child: Box<dyn Child + Send + Sync>,
    pub reader: Box<dyn Read + Send>,
    pub writer: Box<dyn Write + Send>,
    pub shell_program: String,
    /// What only this machine's PTY has; `None` for a server's.
    pub native: Option<Native>,
}

pub(super) struct Native {
    #[cfg(unix)]
    reader_control: Arc<super::unix_reader::ReaderControl>,
}

/// A terminal with no resume line: what the tests and every pane that starts
/// a fresh shell use.
#[cfg(test)]
pub(super) fn spawn_with(
    host: Host,
    size: PtySize,
    build_command: impl FnOnce() -> Result<CommandBuilder, String>,
) -> Result<Arc<Session>, String> {
    spawn_with_resume(host, size, build_command, None)
}

pub(super) fn spawn_with_resume(
    host: Host,
    size: PtySize,
    build_command: impl FnOnce() -> Result<CommandBuilder, String>,
    resume: Option<ResumeLine>,
) -> Result<Arc<Session>, String> {
    #[cfg(windows)]
    let _spawn_guard = lock_lifecycle(&CONPTY_LIFECYCLE_LOCK);

    let pty_system = native_pty_system();
    let pair = pty_system.openpty(size).map_err(|e| e.to_string())?;

    let mut cmd = build_command()?;
    let shell_program = super::shell_init::launched_shell(&mut cmd);
    let child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    drop(pair.slave);

    // Kill the child if any of the pipe setup below fails so the spawned shell
    // can't outlive an aborted pty_open.
    let mut guard = ChildKillGuard::new(child.clone_killer());
    #[cfg(windows)]
    let reader: Box<dyn Read + Send> = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    #[cfg(unix)]
    let (reader, reader_control) =
        super::unix_reader::UnixPtyReader::new(pair.master.as_ref()).map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    guard.disarm();

    run(
        host,
        size,
        resume,
        Parts {
            master: pair.master,
            child,
            #[cfg(windows)]
            reader,
            #[cfg(unix)]
            reader: Box::new(reader),
            writer,
            shell_program,
            native: Some(Native {
                #[cfg(unix)]
                reader_control,
            }),
        },
    )
}

/// Runs a terminal's pieces: the output queue and replay, and the writer,
/// reader and waiter threads.
pub(super) fn run(
    host: Host,
    size: PtySize,
    resume: Option<ResumeLine>,
    parts: Parts,
) -> Result<Arc<Session>, String> {
    let Host {
        id,
        token,
        owner,
        hub,
        class,
        events,
        pane_id,
        link,
        facts,
        colors,
    } = host;
    let Parts {
        master,
        mut child,
        mut reader,
        mut writer,
        shell_program,
        native,
    } = parts;
    let killer = child.clone_killer();
    #[cfg(unix)]
    let reader_control = native.as_ref().map(|n| n.reader_control.clone());
    let shell_pid = child.process_id().unwrap_or(0);

    #[cfg(windows)]
    let job = match child.process_id().filter(|_| native.is_some()) {
        Some(pid) => match crate::modules::proc::job::ProcessJob::create_for(pid) {
            Ok(j) => Some(j),
            Err(e) => {
                log::warn!("pty job-object setup failed for pid={pid}: {e}");
                None
            }
        },
        None => None,
    };

    let finished = Arc::new(AtomicBool::new(false));
    let output = Arc::new(OutputQueue::new(Some(hub.wake())));
    let (input, mut input_rx) = mpsc::channel::<InputMessage>(INPUT_QUEUE);
    let mut resume = resume;
    let color_state = Arc::new(ColorState::new(colors));

    hub.submit(Command::Register {
        id,
        label: owner.clone(),
        queue: output.clone(),
        class,
    });
    // Until the threads below exist, a failure must not leave the hub holding
    // a queue nobody will ever drain.
    let registration = Registration {
        hub: hub.clone(),
        id,
        armed: true,
    };

    let (replay_watch, _replay_watch_rx) = watch::channel(0u64);
    let exit_code = Arc::new(Mutex::new(None));
    let session = Arc::new(Session {
        #[cfg(unix)]
        reader_control: reader_control.clone(),
        #[cfg(windows)]
        _job: job,
        shell_pid,
        shell_program,
        pane_id,
        link: link.clone(),
        facts: facts.clone(),
        attachment: RwLock::new(Attachment::new(owner.clone(), token)),
        replay: Arc::new(Mutex::new(ReplayLog::new(size.cols, size.rows))),
        replay_watch: replay_watch.clone(),
        exit_code: exit_code.clone(),
        killer: Mutex::new(killer),
        input: input.clone(),
        master: Arc::new(Mutex::new(Some(master))),
        output: output.clone(),
        colors: color_state.clone(),
        finished: finished.clone(),
    });

    // The writer thread owns the PTY input: one ordered queue for keystrokes,
    // pastes and terminal replies, with no per-write task or lock.
    let spawn_error =
        |what: &str, e: std::io::Error| format!("could not start PTY {what} thread: {e}");
    thread::Builder::new()
        .name("terax-pty-writer".into())
        .stack_size(WRITER_STACK)
        .spawn(move || {
            while let Some(message) = input_rx.blocking_recv() {
                let result = writer.write_all(&message.bytes).map_err(|e| {
                    log::debug!("pty write failed: {e}");
                    e.to_string()
                });
                if let Some(done) = message.done {
                    let _ = done.send(result);
                }
            }
        })
        .map_err(|e| spawn_error("writer", e))?;

    let spawn_at = Instant::now();
    let output_r = output.clone();
    let replay_r = session.replay.clone();
    let replay_watch_r = replay_watch.clone();
    let facts_r = facts.clone();
    let events_r = events.clone();
    let reader_thread = thread::Builder::new()
        .name("terax-pty-reader".into())
        .stack_size(READER_STACK)
        .spawn(move || {
            let mut buf = [0u8; READ_BUF];
            // Reused for every filtered read: no per-chunk allocation.
            let mut filtered: Vec<u8> = Vec::with_capacity(READ_BUF);
            let mut da_filter = DaFilter::with_colors(color_state);
            let mut agent_detect = AgentDetector::with_link(link).with_facts(
                facts_r.clone(),
                {
                    let events = events_r.clone();
                    Arc::new(move || events.facts_changed())
                },
            );
            let mut first_byte = false;
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        if output_r.is_closed() {
                            #[cfg(windows)]
                            continue;
                            #[cfg(not(windows))]
                            break;
                        }
                        if !first_byte {
                            first_byte = true;
                            log::debug!(
                                "pty first byte after {}ms",
                                spawn_at.elapsed().as_millis()
                            );
                        }
                        let read = &buf[..n];
                        agent_detect.process(read, |event| match event {
                            Signal::Transition(t) => {
                                if matches!(t, Transition::Exited) {
                                    events_r.agent_exited(id);
                                }
                                if facts_r.apply_transition(&t) {
                                    events_r.facts_changed();
                                }
                                events_r.signal(t.into_signal(id));
                            }
                            Signal::Notification(n) => events_r.notify(n.into_event(id)),
                            Signal::Prompt => {
                                // The shell can take input now, so a restored
                                // pane's resume command goes in exactly once.
                                if let Some(resume) = resume.take() {
                                    let mut bytes = resume.line.into_bytes();
                                    bytes.push(b'\n');
                                    let sent = input
                                        .try_send(InputMessage {
                                            bytes,
                                            done: None,
                                        })
                                        .is_ok();
                                    if !sent {
                                        log::debug!("resume line dropped: input queue is full");
                                    }
                                    forget_after_send(sent, &*resume.written);
                                }
                            }
                        });
                        let chunk: &[u8] = if da_filter.passes_through(read) {
                            read
                        } else {
                            filtered.clear();
                            da_filter.process(read, &mut filtered, |reply| {
                                // Replies share the ordered input queue; a full
                                // queue drops one rather than stalling output.
                                if input
                                    .try_send(InputMessage {
                                        bytes: reply.to_vec(),
                                        done: None,
                                    })
                                    .is_err()
                                {
                                    log::debug!("pty terminal reply dropped: input queue is full");
                                }
                            });
                            &filtered
                        };
                        if chunk.is_empty() {
                            continue;
                        }
                        let seq = replay_r.lock().unwrap().push_output(chunk);
                        if let Ok(seq) = seq {
                            let _ = replay_watch_r.send(seq);
                        }
                        if !output_r.push(chunk) {
                            #[cfg(windows)]
                            continue;
                            #[cfg(not(windows))]
                            break;
                        }
                    }
                    Err(e) => {
                        #[cfg(unix)]
                        {
                            output_r.fail_reading();
                            log::error!("pty reader failed: {e}");
                        }
                        #[cfg(windows)]
                        log::debug!("pty reader ended: {e}");
                        break;
                    }
                }
            }
            agent_detect.finish(|event| {
                if let Signal::Transition(t) = event {
                    if facts_r.apply_transition(&t) {
                        events_r.facts_changed();
                    }
                    events_r.signal(t.into_signal(id));
                }
            });
            output_r.finish_reading();
        })
        .map_err(|e| spawn_error("reader", e))?;

    let output_e = output;
    let finished_w = finished;
    let events_w = events.clone();
    let replay_e = session.replay.clone();
    let replay_watch_e = replay_watch.clone();
    let exit_code_e = exit_code.clone();
    #[cfg(windows)]
    let master_e = session.master.clone();
    thread::Builder::new()
        .name("terax-pty-waiter".into())
        .stack_size(WAITER_STACK)
        .spawn(move || {
            let code = match child.wait() {
                Ok(status) => status.exit_code() as i32,
                Err(e) => {
                    log::warn!("pty child wait failed: {e}");
                    -1
                }
            };
            // Arm before ConPTY close and the join: both can depend on credit.
            output_e.begin_exit(EXIT_ACK_TIMEOUT);
            #[cfg(unix)]
            if let Some(control) = &reader_control {
                control.finish();
            }
            #[cfg(windows)]
            {
                // Closing ConPTY can emit a final frame. Keep the reader alive until EOF.
                let master = master_e.lock().unwrap().take();
                if native.is_some() {
                    close_pseudoconsole(&output_e, &CONPTY_LIFECYCLE_LOCK, move || drop(master));
                } else {
                    drop(master);
                }
            }
            if let Err(e) = reader_thread.join() {
                log::error!("pty reader thread panicked: {e:?}");
                output_e.fail_reading();
                output_e.finish_reading();
            }
            // The hub sends the exit frame once the reader drained and every
            // data frame was acknowledged (or the drain deadline passed).
            output_e.set_exit_code(code);
            output_e.wait_finished();
            *exit_code_e.lock().unwrap() = Some(code);
            finished_w.store(true, Ordering::Release);
            // The final value is a wake-up even when the sequence is unchanged.
            let seq = replay_e.lock().unwrap().sequence();
            let _ = replay_watch_e.send(seq);
            events_w.reaped(id);
        })
        .map_err(|e| spawn_error("waiter", e))?;

    registration.disarm();
    Ok(session)
}

/// Unregisters a PTY from the hub unless the spawn completed.
struct Registration {
    hub: Hub,
    id: u32,
    armed: bool,
}

impl Registration {
    fn disarm(mut self) {
        self.armed = false;
    }
}

impl Drop for Registration {
    fn drop(&mut self) {
        if self.armed {
            self.hub.submit(Command::Unregister { id: self.id });
        }
    }
}

/// A stand-in for the frontend and the host, for tests of the session
/// pipeline with this machine's PTY or a server's (`remote.rs`).
#[cfg(test)]
pub(super) mod testing {
    use super::*;
    use crate::modules::pty::hub::{Endpoint, Reply};
    use crate::modules::pty::wire::{decode_frames, Ack, Frame, StreamRequest};
    use std::sync::mpsc as std_mpsc;

    pub struct ChannelReply(pub std_mpsc::Sender<(u16, Vec<u8>)>);

    impl Reply for ChannelReply {
        fn send(self: Box<Self>, status: u16, body: Vec<u8>) {
            let _ = self.0.send((status, body));
        }
    }

    /// A stand-in for the frontend: opens a stream, polls, acknowledges what
    /// it received after every response, and records what arrived.
    pub struct Frontend {
        pub hub: Hub,
        pub label: Arc<str>,
        pub token: u64,
        pub received: Vec<u8>,
        pub acked: u64,
        pub exit: Option<i32>,
        // Read by the Unix tests (they run this machine's PTY).
        #[cfg_attr(not(unix), allow(dead_code))]
        pub max_in_flight: u64,
        pub frames_after_exit: usize,
    }

    impl Frontend {
        pub fn open(hub: &Hub, label: &str) -> Self {
            let (tx, rx) = std_mpsc::channel();
            let label: Arc<str> = Arc::from(label);
            // The page mints its own stream token; any non-zero value works.
            let token = 1;
            hub.submit(Command::OpenStream {
                label: label.clone(),
                token,
                epoch: 0,
                reply: Box::new(move |result| tx.send(result).unwrap()),
            });
            rx.recv_timeout(Duration::from_secs(5)).unwrap().unwrap();
            Self {
                hub: hub.clone(),
                label,
                token,
                received: Vec::new(),
                acked: 0,
                exit: None,
                max_in_flight: 0,
                frames_after_exit: 0,
            }
        }

        pub fn poll_once(&mut self, id: u32, acks: Vec<Ack>) -> Vec<Vec<u8>> {
            let (tx, rx) = std_mpsc::channel();
            self.hub.submit(Command::Request {
                label: self.label.clone(),
                endpoint: Endpoint::Poll,
                request: StreamRequest {
                    token: self.token,
                    epoch: 0,
                    acks,
                    resumes: Vec::new(),
                },
                reply: Box::new(ChannelReply(tx)),
            });
            let (status, body) = rx
                .recv_timeout(Duration::from_secs(10))
                .expect("a response within 10 s");
            assert_eq!(status, 200);
            let mut payloads = Vec::new();
            for frame in decode_frames(&body).unwrap() {
                match frame {
                    Frame::Data {
                        id: i,
                        offset,
                        payload,
                    } if i == id => {
                        assert_eq!(self.exit, None, "no data after the exit frame");
                        assert_eq!(offset, self.received.len() as u64, "gapless stream");
                        self.received.extend_from_slice(payload);
                        payloads.push(payload.to_vec());
                    }
                    Frame::Exit { id: i, code } if i == id => self.exit = Some(code),
                    Frame::Sync { .. } => {}
                    other => panic!("unexpected frame {other:?}"),
                }
                if self.exit.is_some() {
                    self.frames_after_exit += 1;
                }
            }
            payloads
        }

        /// Polls (acknowledging everything received so far) until exit.
        #[cfg_attr(not(unix), allow(dead_code))]
        pub fn run_until_exit(&mut self, id: u32, session: &Session) {
            let mut acks = vec![Ack { id, bytes: 0 }];
            while self.exit.is_none() {
                self.poll_once(id, std::mem::take(&mut acks));
                let in_flight = session.output.diagnostics().in_flight_bytes as u64;
                self.max_in_flight = self.max_in_flight.max(in_flight);
                let end = self.received.len() as u64;
                if end > self.acked {
                    self.acked = end;
                    acks.push(Ack { id, bytes: end });
                }
            }
        }
    }

    /// Records what the app would hear; only the end of a session is awaited.
    pub(super) struct TestEvents {
        reaped: std_mpsc::Sender<()>,
        /// Set by a test that watches for a live agent exit.
        exited: Option<std_mpsc::Sender<u32>>,
    }

    impl PtyEvents for TestEvents {
        fn signal(&self, _: AgentSignal) {}

        fn notify(&self, _: TerminalNotificationEvent) {}

        fn facts_changed(&self) {}

        fn reaped(&self, _: u32) {
            let _ = self.reaped.send(());
        }

        fn agent_exited(&self, id: u32) {
            if let Some(exited) = &self.exited {
                let _ = exited.send(id);
            }
        }
    }

    pub fn host(id: u32, hub: &Hub) -> (Host, std_mpsc::Receiver<()>) {
        let (host, reaped, _exited) = host_that_reports_exits(id, hub, false);
        (host, reaped)
    }

    /// A host whose events also say when an agent was seen to exit.
    pub fn host_that_reports_exits(
        id: u32,
        hub: &Hub,
        record_exits: bool,
    ) -> (Host, std_mpsc::Receiver<()>, std_mpsc::Receiver<u32>) {
        let (reaped, reaped_rx) = std_mpsc::channel();
        let (exited, exited_rx) = std_mpsc::channel();
        (
            Host {
                id,
                token: id as u64,
                owner: Arc::from("main"),
                hub: hub.clone(),
                class: PresentationClass::Focused,
                events: Arc::new(TestEvents {
                    reaped,
                    exited: record_exits.then_some(exited),
                }),
                pane_id: None,
                link: AgentLink::new(),
                facts: Arc::new(crate::modules::pty::facts::TerminalFacts::default()),
                colors: None,
            },
            reaped_rx,
            exited_rx,
        )
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::testing::{host, host_that_reports_exits, Frontend};
    use super::*;
    use crate::modules::pty::wire::Ack;
    use std::sync::mpsc as std_mpsc;

    fn sh(script: &str) -> CommandBuilder {
        let mut command = CommandBuilder::new("/bin/sh");
        command.arg("-c");
        command.arg(script);
        command
    }

    fn start(script: &str) -> (Hub, Arc<Session>, Frontend, std_mpsc::Receiver<()>) {
        let hub = Hub::new();
        let frontend = Frontend::open(&hub, "main");
        let (host, reaped) = host(1, &hub);
        let session = spawn_with(host, PtySize::default(), || Ok(sh(script))).unwrap();
        (hub, session, frontend, reaped)
    }

    /// The session's replay, read from the start, once it holds `needle`.
    fn replay_holds(session: &Arc<Session>, needle: &str) -> bool {
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            let events = session.replay_after(0).unwrap_or_default();
            if String::from_utf8_lossy(&joined(&events)).contains(needle) {
                return true;
            }
            thread::sleep(Duration::from_millis(20));
        }
        false
    }

    #[test]
    fn a_restored_pane_types_its_resume_line_once_the_shell_draws_a_prompt() {
        let hub = Hub::new();
        let (host, _reaped) = host(2, &hub);
        let written = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let flag = written.clone();
        let resume = ResumeLine {
            line: "echo resumed-ok".into(),
            written: Arc::new(move || {
                flag.fetch_add(1, Ordering::SeqCst);
            }),
        };
        // Two prompt marks, then the shell answers every line it is given:
        // the resume line is typed after the first prompt and never again.
        let session = spawn_with_resume(
            host,
            PtySize::default(),
            || {
                Ok(sh(
                    "printf '\\033]133;A\\007'; printf '\\033]133;A\\007'; while read line; do echo \"GOT:$line\"; done",
                ))
            },
            Some(resume),
        )
        .unwrap();
        assert!(
            replay_holds(&session, "GOT:echo resumed-ok"),
            "the resume line reached the shell"
        );
        thread::sleep(Duration::from_millis(300));
        let events = session.replay_after(0).unwrap();
        let output = String::from_utf8_lossy(&joined(&events)).into_owned();
        assert_eq!(
            output.matches("GOT:echo resumed-ok").count(),
            1,
            "typed exactly once, after the first prompt"
        );
        assert_eq!(written.load(Ordering::SeqCst), 1, "the store cleared once");
        session.close_output();
        let _ = session.killer.lock().unwrap().kill();
    }

    #[test]
    fn a_resume_line_that_never_reached_the_shell_keeps_its_session() {
        // The input queue can be full; the store must not forget a session
        // nobody resumed.
        let written = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let flag = written.clone();
        let forget = Arc::new(move || {
            flag.fetch_add(1, Ordering::SeqCst);
        });
        forget_after_send(false, &*forget);
        assert_eq!(written.load(Ordering::SeqCst), 0, "a dropped line forgets nothing");
        forget_after_send(true, &*forget);
        assert_eq!(written.load(Ordering::SeqCst), 1, "a sent line forgets once");
    }

    #[test]
    fn an_agent_seen_to_exit_forgets_its_session() {
        let hub = Hub::new();
        let (host, _reaped, exited) = host_that_reports_exits(3, &hub, true);
        // The shell integration says `claude` started, then that the command
        // ended: the agent's conversation is over, so its session is cleared.
        let session = spawn_with(host, PtySize::default(), || {
            Ok(sh(
                "printf '\\033]133;C;claude\\007'; sleep 0.1; printf '\\033]133;D;0\\007'; sleep 5",
            ))
        })
        .unwrap();
        assert_eq!(
            exited.recv_timeout(Duration::from_secs(5)).unwrap(),
            3,
            "the pane's shell said the agent exited"
        );
        assert!(
            exited.recv_timeout(Duration::from_millis(300)).is_err(),
            "a session is forgotten once"
        );
        session.close_output();
        let _ = session.killer.lock().unwrap().kill();
    }

    #[test]
    fn a_shell_that_ends_is_not_an_agent_exit() {
        let hub = Hub::new();
        let mut frontend = Frontend::open(&hub, "main");
        let (host, reaped, exited) = host_that_reports_exits(4, &hub, true);
        // An app quit hangs every agent up, so the end of the shell must not
        // count: those are the sessions a restart resumes.
        let session = spawn_with(host, PtySize::default(), || {
            Ok(sh("printf '\\033]133;C;claude\\007'; exit 0"))
        })
        .unwrap();
        frontend.run_until_exit(4, &session);
        reaped.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(
            exited.recv_timeout(Duration::from_millis(300)).is_err(),
            "the shell ending is not the agent ending"
        );
        session.close_output();
    }

    #[test]
    fn spawned_wsl_session_stores_the_login_shell_instead_of_the_launcher() {
        use std::os::unix::fs::PermissionsExt;

        let directory = tempfile::tempdir().unwrap();
        let launcher = directory.path().join("wsl.exe");
        std::fs::write(&launcher, "#!/bin/sh\nexit 0\n").unwrap();
        std::fs::set_permissions(&launcher, std::fs::Permissions::from_mode(0o755)).unwrap();

        for shell in ["/usr/bin/pwsh", "/bin/bash", "/usr/bin/fish"] {
            let hub = Hub::new();
            let mut frontend = Frontend::open(&hub, "main");
            let (host, reaped) = host(1, &hub);
            let session = spawn_with(host, PtySize::default(), || {
                let mut command = CommandBuilder::new("wsl.exe");
                command.env("PATH", directory.path());
                command.env("TERAX_WSL_LOGIN_SHELL", shell);
                Ok(command)
            })
            .unwrap();
            frontend.run_until_exit(1, &session);
            reaped.recv_timeout(Duration::from_secs(5)).unwrap();
            assert_eq!(frontend.exit, Some(0));
            assert_eq!(session.shell_program, shell);
        }
    }

    #[test]
    fn output_arrives_in_order_and_the_exit_frame_follows_every_data_frame() {
        let (_hub, session, mut frontend, reaped) =
            start("printf hello; sleep 0.05; printf ' world'; exit 7");
        frontend.run_until_exit(1, &session);
        assert_eq!(frontend.exit, Some(7));
        assert_eq!(String::from_utf8_lossy(&frontend.received), "hello world");
        assert_eq!(
            frontend.frames_after_exit, 1,
            "nothing follows the exit frame"
        );
        reaped.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(session.finished.load(Ordering::Acquire));
    }

    #[test]
    fn a_four_mebibyte_flood_is_flow_controlled_and_complete() {
        let (_hub, session, mut frontend, reaped) =
            start("dd if=/dev/zero bs=65536 count=64 2>/dev/null");
        frontend.run_until_exit(1, &session);
        assert_eq!(frontend.exit, Some(0));
        assert_eq!(frontend.received.len(), 4 * 1024 * 1024);
        assert!(frontend.received.iter().all(|byte| *byte == 0));
        assert!(
            frontend.max_in_flight <= super::super::output::MAX_IN_FLIGHT_BYTES as u64,
            "in flight {}",
            frontend.max_in_flight
        );
        reaped.recv_timeout(Duration::from_secs(5)).unwrap();
    }

    #[test]
    fn output_before_the_receiver_attaches_is_held_not_dropped() {
        let (_hub, session, mut frontend, reaped) = start("printf early; exit 0");
        // The shell is long gone before the frontend announces itself.
        thread::sleep(Duration::from_millis(300));
        assert!(frontend.received.is_empty());
        assert!(!session.finished.load(Ordering::Acquire));
        frontend.run_until_exit(1, &session);
        assert_eq!(String::from_utf8_lossy(&frontend.received), "early");
        assert_eq!(frontend.exit, Some(0));
        reaped.recv_timeout(Duration::from_secs(5)).unwrap();
    }

    #[test]
    fn a_flood_with_no_page_attached_is_held_bounded_and_arrives_complete() {
        // More than the 4 MiB the relay page replays: with no page attached,
        // the queue holds the flood and backpressures the reader, so nothing
        // is dropped while the shells are parked.
        let (_hub, session, mut frontend, reaped) =
            start("dd if=/dev/zero bs=65536 count=128 2>/dev/null");
        thread::sleep(Duration::from_millis(300));
        let diagnostics = session.output.diagnostics();
        assert!(
            diagnostics.pending_bytes + diagnostics.in_flight_bytes
                <= super::super::output::MAX_BUFFERED_BYTES,
            "held bytes stay bounded: {} + {}",
            diagnostics.pending_bytes,
            diagnostics.in_flight_bytes
        );
        frontend.run_until_exit(1, &session);
        assert_eq!(frontend.received.len(), 8 * 1024 * 1024);
        assert!(frontend.received.iter().all(|byte| *byte == 0));
        reaped.recv_timeout(Duration::from_secs(10)).unwrap();
    }

    #[test]
    fn a_stalled_parser_cannot_pin_a_flood_forever_when_the_session_is_closed() {
        let (_hub, session, mut frontend, reaped) = start("yes");
        // Attach and read one response, then stop acknowledging entirely.
        frontend.poll_once(1, vec![Ack { id: 1, bytes: 0 }]);
        thread::sleep(Duration::from_millis(200));
        let diagnostics = session.output.diagnostics();
        assert!(diagnostics.in_flight_bytes > 0);
        assert!(
            diagnostics.in_flight_bytes + diagnostics.pending_bytes
                <= super::super::output::MAX_BUFFERED_BYTES,
            "backpressure bounds the queue: {} + {}",
            diagnostics.in_flight_bytes,
            diagnostics.pending_bytes
        );
        // What `pty_close` does: close output, kill, then drop the session.
        // Dropping the master hangs up the terminal, which also frees a child
        // blocked on a full output buffer that SIGHUP alone cannot reach.
        session.close_output();
        let _ = session.killer.lock().unwrap().kill();
        drop(session);
        reaped.recv_timeout(Duration::from_secs(10)).unwrap();
    }

    #[test]
    fn writes_are_ordered_through_the_single_writer_thread() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        let (_hub, session, mut frontend, reaped) = start("stty raw -echo; printf ready; cat");
        let mut acks = vec![Ack { id: 1, bytes: 0 }];
        let poll = |frontend: &mut Frontend, acks: &mut Vec<Ack>| {
            frontend.poll_once(1, std::mem::take(acks));
            acks.push(Ack {
                id: 1,
                bytes: frontend.received.len() as u64,
            });
        };
        let deadline = Instant::now() + Duration::from_secs(10);
        while frontend.received != b"ready" && Instant::now() < deadline {
            poll(&mut frontend, &mut acks);
        }
        // Concurrent callers each wait for their own completion; the writer
        // thread applies them in submission order.
        runtime.block_on(async {
            for chunk in [&b"one "[..], b"two ", b"three"] {
                session.write(chunk.to_vec()).await.unwrap();
            }
        });
        while frontend.received.len() < "readyone two three".len() && Instant::now() < deadline {
            poll(&mut frontend, &mut acks);
        }
        assert_eq!(
            String::from_utf8_lossy(&frontend.received),
            "readyone two three"
        );
        session.close_output();
        let _ = session.killer.lock().unwrap().kill();
        reaped.recv_timeout(Duration::from_secs(10)).unwrap();
    }

    #[test]
    fn terminal_replies_use_the_ordered_input_queue() {
        let (_hub, session, mut frontend, reaped) = start(
            "stty raw -echo; printf '\\033[c'; dd bs=1 count=12 2>/dev/null | od -An -c; exit 0",
        );
        frontend.run_until_exit(1, &session);
        let text = String::from_utf8_lossy(&frontend.received).to_string();
        // The DA1 query is answered, not displayed; the reply reached stdin.
        assert!(!text.contains('\u{1b}'), "{text:?}");
        assert!(text.contains('?') && text.contains('c'), "{text:?}");
        reaped.recv_timeout(Duration::from_secs(5)).unwrap();
    }

    fn theme(background: [u8; 3]) -> TerminalColors {
        TerminalColors {
            foreground: [0xfb, 0xfb, 0xfb],
            background,
            cursor: [0xff, 0xff, 0xff],
            palette: [[0; 3]; 16],
        }
    }

    #[test]
    fn colour_queries_get_the_live_theme_before_the_program_gives_up() {
        let hub = Hub::new();
        let mut frontend = Frontend::open(&hub, "main");
        let (mut host, reaped) = host(1, &hub);
        host.colors = Some(theme([0x09, 0x0b, 0x0c]));
        // Two background queries each followed by DA1, the way agent CLIs
        // probe; the theme changes between them (36 + 37 bytes of reply).
        let script = "stty raw -echo; \
            printf '\\033]11;?\\007\\033[c'; \
            dd bs=1 count=36 2>/dev/null | cat -v; \
            dd bs=1 count=1 of=/dev/null 2>/dev/null; \
            printf '\\033]11;?\\033\\\\\\033[c'; \
            dd bs=1 count=37 2>/dev/null | cat -v; exit 0";
        let session = spawn_with(host, PtySize::default(), || Ok(sh(script))).unwrap();
        let first = "^[]11;rgb:0909/0b0b/0c0c^G^[[?62;22;52c";
        let deadline = Instant::now() + Duration::from_secs(10);
        while frontend.received.len() < first.len() && Instant::now() < deadline {
            frontend.poll_once(1, vec![Ack { id: 1, bytes: 0 }]);
        }
        assert_eq!(String::from_utf8_lossy(&frontend.received), first);
        session.set_colors(theme([0xff, 0xff, 0xff]));
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .unwrap();
        runtime.block_on(session.write(vec![b'!'])).unwrap();
        frontend.run_until_exit(1, &session);
        let text = String::from_utf8_lossy(&frontend.received).to_string();
        assert!(!text.contains('\u{1b}'), "a query leaked as text: {text:?}");
        let second = "^[]11;rgb:ffff/ffff/ffff^[\\^[[?62;22;52c";
        assert_eq!(text.trim(), format!("{first}{second}"));
        reaped.recv_timeout(Duration::from_secs(5)).unwrap();
    }

    #[test]
    fn replay_changes_wake_a_subscriber_and_resume_exactly_after_the_checkpoint() {
        let (_hub, session, _frontend, reaped) =
            start("stty raw -echo; printf one; sleep 0.6; printf two; sleep 30");
        let mut notices = session.subscribe_replay();
        let deadline = Instant::now() + Duration::from_secs(10);
        while !String::from_utf8_lossy(&joined(&session.replay_snapshot().events)).contains("one")
        {
            assert!(Instant::now() < deadline, "no first output");
            thread::sleep(Duration::from_millis(10));
        }
        let checkpoint = session.replay_sequence();
        // "one" may have been written after `notices` was created but before
        // the checkpoint: that change is already in the receiver as unseen, so
        // `changed()` would return at once with the checkpoint's own value.
        notices.borrow_and_update();
        assert!(session.replay_after(checkpoint).unwrap().is_empty());
        tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap()
            .block_on(async {
                tokio::time::timeout(Duration::from_secs(10), notices.changed())
                    .await
                    .expect("a replay change wakes the subscriber")
                    .unwrap();
            });
        assert!(*notices.borrow() > checkpoint);
        let resumed = joined(&session.replay_after(checkpoint).unwrap());
        assert_eq!(
            String::from_utf8_lossy(&resumed),
            "two",
            "exactly the events after the checkpoint"
        );
        session.close_output();
        let _ = session.killer.lock().unwrap().kill();
        reaped.recv_timeout(Duration::from_secs(10)).unwrap();
    }

    #[test]
    fn a_resize_to_the_shell_s_own_size_adds_nothing_to_the_replay() {
        let (_hub, session, _frontend, reaped) = start("sleep 30");
        let snapshot = session.replay_snapshot();
        let (cols, rows) = (snapshot.cols, snapshot.rows);
        let before = session.replay_sequence();
        session.resize_remote(cols, rows).unwrap();
        assert_eq!(session.replay_sequence(), before, "a repeat is not logged");
        session.resize_remote(cols + 1, rows).unwrap();
        assert!(session.replay_sequence() > before, "a real change is");
        session.close_output();
        let _ = session.killer.lock().unwrap().kill();
        reaped.recv_timeout(Duration::from_secs(10)).unwrap();
    }

    fn joined(events: &[crate::modules::pty::replay::ReplayEvent]) -> Vec<u8> {
        let mut bytes = Vec::new();
        for event in events {
            if let crate::modules::pty::replay::ReplayEvent::Output { bytes: chunk } = event {
                bytes.extend_from_slice(chunk);
            }
        }
        bytes
    }

    #[test]
    fn dropping_the_session_kills_the_child() {
        let hub = Hub::new();
        let (host, _reaped) = host(2, &hub);
        let session = spawn_with(host, PtySize::default(), || Ok(sh("sleep 30"))).unwrap();
        let pid = session.shell_pid as i32;
        assert!(pid > 0);
        assert_eq!(unsafe { libc::kill(pid, 0) }, 0, "child alive before drop");
        drop(session);
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut exited = false;
        while Instant::now() < deadline {
            let mut status = 0;
            let waited = unsafe { libc::waitpid(pid, &mut status, libc::WNOHANG) };
            // The waiter thread may have reaped it first (ECHILD) or we did.
            if waited == pid || (waited == -1 && unsafe { libc::kill(pid, 0) } != 0) {
                exited = true;
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        assert!(exited, "child still running 5 s after Session drop");
    }

    #[test]
    fn a_shell_that_exits_instantly_is_reaped_after_delivery() {
        let (_hub, session, mut frontend, reaped) = start("exit 0");
        thread::sleep(Duration::from_millis(100));
        assert!(
            !session.finished.load(Ordering::Acquire),
            "exit is held for the frontend"
        );
        frontend.run_until_exit(1, &session);
        assert_eq!(frontend.exit, Some(0));
        reaped.recv_timeout(Duration::from_secs(5)).unwrap();
        drop_session(session);
    }

    /// A reader parked in `push` because the frontend has not caught up.
    fn blocked_reader(
        output: &Arc<OutputQueue>,
    ) -> (thread::JoinHandle<()>, std_mpsc::Receiver<bool>) {
        use crate::modules::pty::output::MAX_IN_FLIGHT_BYTES;
        assert!(output.push(&vec![0; MAX_IN_FLIGHT_BYTES]));
        let mut sent = Vec::new();
        output
            .take_into(&mut sent, usize::MAX, Instant::now())
            .unwrap();
        assert!(output.push(&vec![0; MAX_IN_FLIGHT_BYTES]));
        let (done, pushed) = std_mpsc::channel();
        let output = output.clone();
        let reader = thread::spawn(move || {
            done.send(output.push(&[1; 4096])).unwrap();
        });
        assert!(
            pushed.recv_timeout(Duration::from_millis(100)).is_err(),
            "the reader must be waiting for credit"
        );
        (reader, pushed)
    }

    #[test]
    fn closing_the_console_does_not_wait_for_the_frontend_while_holding_the_lifecycle_lock() {
        let output = Arc::new(OutputQueue::new(None));
        let (reader, pushed) = blocked_reader(&output);
        let lifecycle = Arc::new(Mutex::new(()));
        // Stands in for ClosePseudoConsole: it returns only once the reader has
        // taken what conhost still holds. No acknowledgement ever arrives.
        let (closed, closed_rx) = std_mpsc::channel();
        let closer = {
            let (output, lifecycle) = (output.clone(), lifecycle.clone());
            thread::spawn(move || {
                close_pseudoconsole(&output, &lifecycle, || {
                    let drained = pushed.recv_timeout(Duration::from_secs(5)).is_ok();
                    closed.send(drained).unwrap();
                });
            })
        };
        assert_eq!(
            closed_rx.recv_timeout(Duration::from_secs(10)),
            Ok(true),
            "the close waited on a reader that was blocked on credit"
        );
        closer.join().unwrap();
        reader.join().unwrap();
        // The lock is free again right away for the next terminal.
        let started = Instant::now();
        drop(lock_lifecycle(&lifecycle));
        assert!(started.elapsed() < Duration::from_secs(1));
    }

    #[test]
    fn the_reader_is_released_before_the_lifecycle_lock_is_taken() {
        let output = Arc::new(OutputQueue::new(None));
        let (reader, pushed) = blocked_reader(&output);
        let lifecycle = Arc::new(Mutex::new(()));
        // Another terminal is mid-spawn and holds the lock.
        let spawning = lock_lifecycle(&lifecycle);
        let closer = {
            let (output, lifecycle) = (output.clone(), lifecycle.clone());
            thread::spawn(move || close_pseudoconsole(&output, &lifecycle, || {}))
        };
        assert_eq!(
            pushed.recv_timeout(Duration::from_secs(5)),
            Ok(true),
            "the reader stays blocked while the closer queues for the lock"
        );
        assert!(!closer.is_finished(), "the close still waits its turn");
        drop(spawning);
        closer.join().unwrap();
        reader.join().unwrap();
    }

    #[test]
    fn the_close_runs_exactly_once_and_under_the_lock() {
        let output = OutputQueue::new(None);
        let lifecycle = Mutex::new(());
        let mut ran = 0;
        close_pseudoconsole(&output, &lifecycle, || {
            ran += 1;
            assert!(lifecycle.try_lock().is_err(), "the close holds the lock");
        });
        assert_eq!(ran, 1);
        assert!(lifecycle.try_lock().is_ok(), "released afterwards");
    }

    #[test]
    fn a_panic_during_a_close_does_not_poison_later_terminals() {
        let output = OutputQueue::new(None);
        let lifecycle = Mutex::new(());
        let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            close_pseudoconsole(&output, &lifecycle, || panic!("conhost vanished"));
        }));
        assert!(panicked.is_err());
        assert!(lifecycle.is_poisoned());
        let mut ran = false;
        close_pseudoconsole(&output, &lifecycle, || ran = true);
        assert!(ran);
        drop(lock_lifecycle(&lifecycle));
    }
}
