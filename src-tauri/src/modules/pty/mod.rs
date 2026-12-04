pub(crate) mod agent_detect;
mod attachment;
mod da_filter;
pub(crate) mod facts;
mod foreground;
mod gate;
mod handoff;
pub(crate) mod hub;
mod output;
pub mod paste_image;
mod presentation;
pub(crate) mod protocol;
mod queue;
pub(crate) mod remote;
mod replay;
mod session;
pub(crate) mod shell_init;
mod terminal_colors;
#[cfg(unix)]
mod unix_reader;
mod wake;
mod wire;

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};

use base64::Engine;
use serde::Serialize;
use std::thread;
use std::time::{Duration, Instant};

use portable_pty::PtySize;
use tauri::Manager;

use crate::modules::control::ControlState;
use crate::modules::workspace::{user_spawn_cwd_or_home, WorkspaceEnv, WorkspaceRegistry};
use attachment::{AttachToken, LeaseEpoch};
use hub::{Command, Hub};
pub use presentation::PresentationClass;
pub use protocol::stream_protocol;
pub(crate) use handoff::Frozen;
pub(crate) use replay::{ReplayError, ReplayEvent};
pub(crate) use session::{ReplaySnapshot, Session};
pub(crate) use terminal_colors::TerminalColors;

/// Largest `pty_set_presentation` batch accepted; a window never has more
/// terminals than this, so anything larger is a malformed request.
const MAX_PRESENTATION_BATCH: usize = 4096;

/// A live terminal resolved from a frontend pane id.
#[derive(Clone)]
pub struct PaneTarget {
    pub pty_id: u32,
    pub host: Arc<str>,
    pub link: Arc<agent_detect::AgentLink>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PtyHandoffCheckpoint {
    pty_id: u32,
    checkpoint: String,
    cols: u16,
    rows: u16,
    attach_token: String,
}

#[derive(Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PtyLeaseAck {
    pub pty_id: u32,
    pub attach_token: String,
    pub lease_epoch: String,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PtyReplayEvent {
    Output { data: String },
    Resize { cols: u16, rows: u16 },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PtyReplayPayload {
    pty_id: u32,
    cols: u16,
    rows: u16,
    attach_token: String,
    lease_epoch: String,
    /// Offset of the first live data frame after `events`; the receiver
    /// starts counting there instead of at zero.
    stream_offset: u64,
    events: Vec<PtyReplayEvent>,
}

/// Decimals cross IPC as strings so a token or epoch above 2^53 keeps every
/// digit; a JS number would silently round it and break the lease check.
fn parse_handoff(value: &str) -> Result<u64, String> {
    value
        .parse()
        .map_err(|_| format!("invalid handoff id: {value}"))
}

fn parse_leases(leases: &[PtyLeaseAck]) -> Result<Vec<(u32, u64, u64)>, String> {
    leases
        .iter()
        .map(|lease| {
            let token = lease
                .attach_token
                .parse()
                .map_err(|_| format!("invalid attach token for terminal {}", lease.pty_id))?;
            let epoch = lease
                .lease_epoch
                .parse()
                .map_err(|_| format!("invalid lease epoch for terminal {}", lease.pty_id))?;
            Ok((lease.pty_id, token, epoch))
        })
        .collect()
}

fn to_replay_payload(replay: handoff::Replay) -> PtyReplayPayload {
    PtyReplayPayload {
        pty_id: replay.pty_id,
        cols: replay.cols,
        rows: replay.rows,
        attach_token: replay.token.to_string(),
        lease_epoch: replay.epoch.to_string(),
        stream_offset: replay.stream_offset,
        events: replay
            .events
            .into_iter()
            .map(|event| match event {
                replay::ReplayEvent::Output { bytes } => PtyReplayEvent::Output {
                    data: base64::engine::general_purpose::STANDARD.encode(bytes),
                },
                replay::ReplayEvent::Resize { cols, rows } => PtyReplayEvent::Resize { cols, rows },
            })
            .collect(),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CleanupReason {
    Navigation,
    WindowDestroyed,
    AppShutdown,
}

pub struct PtyState {
    sessions: RwLock<HashMap<u32, Arc<Session>>>,
    // Starts at 1 so freshly-handed-out ids are never 0, which the frontend
    // sometimes treats as "unset". Increments monotonically; never reused.
    next_id: AtomicU32,
    next_token: AtomicU64,
    /// Unique per process: PTY ids restart at 1 on every launch, so a saved
    /// layout may only reclaim a shell when its recorded instance matches.
    instance_id: u64,
    /// Handoff ids this process minted for a rescue. A destroyed window spares
    /// terminals detached for one of these; an ordinary handoff whose target
    /// vanished must still reap its shells.
    rescues: Mutex<HashSet<u64>>,
    /// Terminals frozen for a label by its own reload, waiting for the new
    /// page under the same label to take them. Keyed by that label.
    parked: Mutex<HashMap<String, Parked>>,
    /// Steps of live handoffs in flight, so the commit can log where the
    /// milliseconds went. Removed at commit and rollback.
    handoffs: Mutex<HashMap<u64, HandoffTiming>>,
    /// Bumped when a shell's title, cwd or agent state changes, so the
    /// monitor's tab list can follow without a window publishing it.
    facts: tokio::sync::watch::Sender<u64>,
    _facts_keepalive: tokio::sync::watch::Receiver<u64>,
    hub: Hub,
    /// Resolved from the app's config on the first `terax-pty` request.
    origins: OnceLock<gate::AllowedOrigins>,
}

/// One live handoff's wall-clock steps. `attached_at` is when the target's
/// `pty_attach` started, so the gap after `detached_at` is the move itself.
#[derive(Default)]
struct HandoffTiming {
    prepare: Option<Duration>,
    detach: Option<Duration>,
    attach: Option<Duration>,
    detached_at: Option<Instant>,
    attached_at: Option<Instant>,
    attached_ended_at: Option<Instant>,
}

const HANDOFF_TIMING_CAP: usize = 64;

fn with_timing(state: &PtyState, handoff: u64, update: impl FnOnce(&mut HandoffTiming)) {
    let mut map = state.handoffs.lock().unwrap();
    if map.len() >= HANDOFF_TIMING_CAP && !map.contains_key(&handoff) {
        // A page that died mid-move never commits; keep the map bounded.
        if let Some(oldest) = map.keys().next().copied() {
            map.remove(&oldest);
        }
    }
    update(map.entry(handoff).or_default());
}

/// A label's shells, frozen for the page that takes the label back. `at` is
/// when they were parked, so a set nobody claims can expire.
pub(crate) struct Parked {
    handoff: u64,
    frozen: Vec<Frozen>,
    at: Instant,
}

impl Default for PtyState {
    fn default() -> Self {
        let (facts, facts_keepalive) = tokio::sync::watch::channel(0u64);
        Self {
            sessions: RwLock::new(HashMap::new()),
            next_id: AtomicU32::new(1),
            next_token: AtomicU64::new(1),
            instance_id: random_instance_id(),
            rescues: Mutex::new(HashSet::new()),
            parked: Mutex::new(HashMap::new()),
            handoffs: Mutex::new(HashMap::new()),
            facts,
            _facts_keepalive: facts_keepalive,
            hub: Hub::new(),
            origins: OnceLock::new(),
        }
    }
}

/// What a live terminal contributes to the monitor's tab list.
#[derive(Clone, Debug)]
pub(crate) struct LivePane {
    pub pty_id: u32,
    pub title: Option<String>,
    pub cwd: Option<String>,
    pub agent: facts::AgentView,
}

/// A process-unique id, from the OS CSPRNG when one is available.
fn random_instance_id() -> u64 {
    hub::os_token().unwrap_or_else(|_| {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|elapsed| elapsed.as_nanos() as u64)
            .unwrap_or(1)
            ^ u64::from(std::process::id())
    })
}

impl PtyState {
    /// Removes a session from the registry and from the hub's delivery set.
    pub(super) fn take(&self, id: u32) -> Option<Arc<Session>> {
        let session = self.sessions.write().unwrap().remove(&id);
        if session.is_some() {
            self.hub.submit(Command::Unregister { id });
            // A shell that came or went changes the monitor's list too, so the
            // same watch that reports facts also reports the set of shells.
            self.note_facts_changed();
        }
        session
    }

    /// The live terminal currently bound to a frontend pane, newest first when
    /// a pane was respawned. Finished sessions are not live.
    pub fn pane_target(&self, pane_id: u32) -> Option<PaneTarget> {
        let sessions = self.sessions.read().unwrap();
        sessions
            .iter()
            .filter(|(_, session)| {
                session.pane_id == Some(pane_id) && !session.finished.load(Ordering::Acquire)
            })
            .max_by_key(|(id, _)| **id)
            .map(|(id, session)| PaneTarget {
                pty_id: *id,
                host: session.host(),
                link: session.link.clone(),
            })
    }

    /// A live session by id, for the remote server's viewer streams.
    pub(crate) fn session(&self, id: u32) -> Option<Arc<Session>> {
        self.sessions.read().unwrap().get(&id).cloned()
    }

    /// Every shell's title, cwd and agent, for the monitor's tab list.
    pub(crate) fn live_panes(&self) -> Vec<LivePane> {
        self.sessions
            .read()
            .unwrap()
            .iter()
            .map(|(id, session)| LivePane {
                pty_id: *id,
                title: session.facts.title(),
                cwd: session.facts.cwd(),
                agent: session.facts.agent(),
            })
            .collect()
    }

    /// A shell's title, cwd or agent moved, or a shell joined or left.
    pub fn note_facts_changed(&self) {
        self.facts.send_modify(|version| *version += 1);
    }

    /// Fires after `note_facts_changed`, coalesced by the caller.
    pub fn subscribe_facts(&self) -> tokio::sync::watch::Receiver<u64> {
        self.facts.subscribe()
    }

    /// The window's page navigated away (reload, HMR): its stream token dies
    /// and its terminals stop producing output until the new page's
    /// `pty_close_all` reaps them, exactly as when their channel went away.
    pub fn reset_webview(&self, label: &str) {
        cleanup_webview(self, label, CleanupReason::Navigation);
    }

    /// The webview is gone: close every terminal it owned.
    pub fn destroy_webview(&self, label: &str) {
        cleanup_webview(self, label, CleanupReason::WindowDestroyed);
    }

    /// Native window occlusion or system sleep: every terminal of the window
    /// drops to the occluded cadence without a frontend round trip.
    pub fn set_window_hidden(&self, label: &str, hidden: bool) {
        self.hub.submit(Command::WindowHidden {
            label: Arc::from(label),
            hidden,
        });
    }
}

/// Unifies page-navigation, window-destruction and shutdown cleanup. A
/// destroyed source window must not kill terminals already frozen for a
/// handoff: the target window is about to attach them.
pub fn cleanup_webview(state: &PtyState, label: &str, reason: CleanupReason) -> usize {
    match reason {
        CleanupReason::Navigation => {
            state.hub.submit(Command::ResetWebview {
                label: Arc::from(label),
            });
            // A terminal frozen for a handoff or parked for a reload still
            // names this label as its host, and a relay window rebuilt under
            // that label loads a page too. Closing its output here would end
            // its reader for good: the page that takes it back would attach a
            // shell that runs commands and never shows anything again.
            for session in state.sessions.read().unwrap().values() {
                if &*session.host() == label && !spares_destroyed_window(state, session, label) {
                    session.close_output();
                }
            }
            return 0;
        }
        CleanupReason::WindowDestroyed | CleanupReason::AppShutdown => {}
    }
    let mut spared: Vec<u32> = Vec::new();
    let owned: Vec<(u32, Arc<Session>)> = {
        let mut sessions = state.sessions.write().unwrap();
        let mut ids: Vec<u32> = Vec::new();
        for (id, session) in sessions.iter() {
            if &*session.host() != label {
                continue;
            }
            if reason == CleanupReason::WindowDestroyed
                && spares_destroyed_window(state, session, label)
            {
                spared.push(*id);
            } else {
                ids.push(*id);
            }
        }
        ids.into_iter()
            .filter_map(|id| sessions.remove(&id).map(|session| (id, session)))
            .collect()
    };
    // A spared terminal outlives the window, so the hub must keep serving it:
    // its entry is only relabelled when the next window attaches it, and a
    // forgotten entry leaves a shell that runs commands and shows nothing.
    state.hub.submit(Command::RemoveWebview {
        label: Arc::from(label),
        keep: spared,
    });
    let count = owned.len();
    for (id, session) in owned {
        reap(id, session, "webview cleanup");
    }
    count
}

/// A destroyed window must not kill terminals a handoff already took out of
/// it. `Preparing` is frozen for a target that is about to attach. `Detached`
/// is spared only for a rescue (a handoff id this process minted for one):
/// an ordinary handoff whose target crashed or never answered has nobody left
/// to attach it, so its shells must die with the source window as they did
/// before rescues existed.
fn spares_destroyed_window(state: &PtyState, session: &Session, label: &str) -> bool {
    // Drop the attachment guard before taking `rescues`: rescue_prepare takes
    // them in the other order.
    let (phase, handoff, to) = {
        let attachment = session.attachment.read().unwrap();
        (attachment.phase(), attachment.handoff_id(), attachment.handoff_to())
    };
    match phase {
        attachment::AttachmentPhase::Preparing => true,
        attachment::AttachmentPhase::Detached => {
            let parked_here = to.as_deref() == Some(label)
                && handoff.is_some_and(|id| {
                    state
                        .parked
                        .lock()
                        .unwrap()
                        .get(label)
                        .is_some_and(|parked| parked.handoff == id)
                });
            parked_here
                || (handoff.is_some_and(|id| state.rescues.lock().unwrap().contains(&id))
                    && to.as_deref() != Some(label))
        }
        _ => false,
    }
}

fn check_presentation_batch(ids: &[u32]) -> Result<(), String> {
    if ids.len() > MAX_PRESENTATION_BATCH {
        return Err(format!(
            "pty_set_presentation: at most {MAX_PRESENTATION_BATCH} ids per call"
        ));
    }
    Ok(())
}

/// Closes output, kills the child and drops the session off the caller's
/// thread (`ClosePseudoConsole` can block until conhost drains).
fn reap(id: u32, session: Arc<Session>, reason: &str) {
    session.close_output();
    if let Err(e) = session.killer.lock().unwrap().kill() {
        // Non-fatal: the child may already have exited on its own (e.g. the
        // user ran `exit`). Log so this isn't invisible during debugging.
        log::debug!("pty {reason}: kill id={id} returned {e}");
    }
    thread::Builder::new()
        .name(format!("terax-pty-drop-{id}"))
        .spawn(move || {
            let t0 = std::time::Instant::now();
            session::drop_session(session);
            log::info!(
                "pty session id={id} dropped in {}ms",
                t0.elapsed().as_millis()
            );
        })
        .expect("spawn pty drop thread");
}

#[derive(serde::Serialize)]
pub struct PtyOpenResult {
    pub id: u32,
    pub token: String,
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn pty_open(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    state: tauri::State<'_, PtyState>,
    control: tauri::State<'_, ControlState>,
    cols: u16,
    rows: u16,
    cwd: Option<String>,
    workspace: Option<WorkspaceEnv>,
    blocks: Option<bool>,
    shell: Option<String>,
    pane_id: Option<u32>,
    presentation: Option<PresentationClass>,
    colors: Option<TerminalColors>,
) -> Result<PtyOpenResult, String> {
    let workspace = WorkspaceEnv::from_option(workspace);
    let blocks = blocks.unwrap_or(false);
    // A Windows helper cannot execute inside WSL without explicit path and
    // network translation. Do not inject credentials for a broken command.
    let control_env = if workspace.is_wsl() || workspace.is_ssh() {
        None
    } else {
        pane_id.and_then(|pane_id| control.shell_env(pane_id))
    };
    let id = state.next_id.fetch_add(1, Ordering::Relaxed);
    let token = state.next_token.fetch_add(1, Ordering::Relaxed);
    let credential = control_env.clone();
    let pending_credential = credential.as_ref().map(|env| control.pending_shell(env));
    let control_app = app.clone();
    let owner: Arc<str> = Arc::from(webview.label());
    let hub = state.hub.clone();
    let class = presentation.unwrap_or_default();
    let session = tauri::async_runtime::spawn_blocking(move || {
        // Authorizing the directory canonicalizes it, which touches the disk
        // (a network volume, or wsl.exe for a WSL workspace): never on a worker.
        let registry = app.state::<WorkspaceRegistry>();
        let cwd = if workspace.is_ssh() {
            // A server path, as the server spells it: it must be inside a
            // folder of the space; otherwise the terminal opens in the
            // space's folder.
            cwd.map(|cwd| cwd.trim().to_string())
                .filter(|cwd| !cwd.is_empty() && registry.covers(&workspace, cwd))
        } else {
            user_spawn_cwd_or_home(&registry, cwd.as_deref(), &workspace)
        };
        session::spawn(
            id,
            token,
            app,
            owner,
            hub,
            class,
            cols,
            rows,
            cwd,
            workspace,
            blocks,
            shell,
            control_env,
            colors,
            pane_id,
        )
    })
    .await
    .map_err(|e| {
        log::error!("pty_open join failed: {e}");
        e.to_string()
    })?
    .map_err(|e| {
        log::error!("pty_open failed: {e}");
        e
    })?;
    let attachment_token = session.attachment_token().to_string();
    state.sessions.write().unwrap().insert(id, session);
    state.note_facts_changed();
    if let Some(env) = credential {
        control.activate_shell(
            &env,
            id,
            &crate::modules::agent_events::TauriAgentHost(&control_app),
        );
    }
    drop(pending_credential);
    // The shell can exit before this insert (instant failure, `exit` in an rc
    // file); the waiter's reap then ran with the id absent. Re-check and reap
    // so the pseudoconsole isn't stranded.
    let finished = state
        .sessions
        .read()
        .unwrap()
        .get(&id)
        .map(|s| s.finished.load(Ordering::Acquire))
        .unwrap_or(false);
    if finished {
        if let Some(s) = state.take(id) {
            thread::Builder::new()
                .name(format!("terax-pty-drop-{id}"))
                .spawn(move || session::drop_session(s))
                .expect("spawn pty drop thread");
        }
    }
    log::info!("pty opened id={id} cols={cols} rows={rows}");
    Ok(PtyOpenResult {
        id,
        token: attachment_token,
    })
}

// Input is the latency-critical path: raw body + id header skips JSON
// serialization of every keystroke on both sides of the IPC boundary.
#[tauri::command]
pub async fn pty_write(
    webview: tauri::Webview,
    state: tauri::State<'_, PtyState>,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let id: u32 = request
        .headers()
        .get("x-pty-id")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| "pty_write: missing x-pty-id header".to_string())?;
    let token: AttachToken = request
        .headers()
        .get("x-pty-token")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| "pty_write: missing x-pty-token header".to_string())?;
    let epoch: LeaseEpoch = request
        .headers()
        .get("x-pty-epoch")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| "pty_write: missing x-pty-epoch header".to_string())?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("pty_write: expected raw body".to_string());
    };
    let session = state
        .sessions
        .read()
        .unwrap()
        .get(&id)
        .cloned()
        .ok_or_else(|| {
            log::warn!("pty_write: unknown id={id}");
            "no session".to_string()
        })?;
    if !session.authorizes(webview.label(), token, epoch) {
        log::warn!("pty_write: unauthorized write id={id}");
        return Err("pty_write: not the active attachment".to_string());
    }
    // One ordered queue per session feeds a dedicated writer thread: no task
    // spawn or lock per keystroke, and the result is the real pipe write's.
    session.write(bytes.clone()).await.map_err(|e| {
        log::debug!("pty_write id={id} failed: {e}");
        e
    })
}

#[tauri::command]
pub fn pty_resize(
    webview: tauri::Webview,
    state: tauri::State<PtyState>,
    id: u32,
    cols: u16,
    rows: u16,
    token: u64,
    epoch: u64,
) -> Result<(), String> {
    let session = state
        .sessions
        .read()
        .unwrap()
        .get(&id)
        .cloned()
        .ok_or_else(|| {
            log::warn!("pty_resize: unknown id={id}");
            "no session".to_string()
        })?;
    if !session.authorizes(webview.label(), token, epoch) {
        log::warn!("pty_resize: unauthorized resize id={id}");
        return Err("pty_resize: not the active attachment".to_string());
    }
    let result = session
        .resize(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| {
            log::warn!("pty_resize id={id} failed: {e}");
            e
        });
    result
}

/// Pushes the terminal's theme so colour queries (`OSC 4/10/11/12`,
/// `CSI ? 996 n`) are answered by the reader without a webview round trip.
#[tauri::command]
pub fn pty_set_colors(
    state: tauri::State<PtyState>,
    id: u32,
    colors: TerminalColors,
) -> Result<(), String> {
    let session = state
        .sessions
        .read()
        .unwrap()
        .get(&id)
        .cloned()
        .ok_or_else(|| "no session".to_string())?;
    session.set_colors(colors);
    Ok(())
}

#[tauri::command]
pub fn pty_close(
    state: tauri::State<PtyState>,
    webview: tauri::Webview,
    id: u32,
    handoff_id: Option<String>,
) -> Result<(), String> {
    let handoff = handoff_id.as_deref().map(parse_handoff).transpose()?;
    close_session(&state, id, Some(webview.label()), handoff)
}

/// A terminal moving between windows belongs to its handoff transaction, not
/// to whichever view last showed it. Closing it then is only allowed for that
/// transaction (its abort path); a stray close from the source window's view
/// teardown would otherwise kill the process mid-move.
fn close_allowed(
    session: &Session,
    label: Option<&str>,
    handoff: Option<attachment::HandoffId>,
) -> bool {
    session.attachment.read().unwrap().closable_by(label, handoff)
}

/// A view outside any window (the monitor) closed a tab. The shells go with
/// the tab whoever shows them, so the same close path runs here.
pub(crate) fn close_from_view(state: &PtyState, id: u32) -> Result<(), String> {
    close_session(state, id, None, None)
}

fn close_session(
    state: &PtyState,
    id: u32,
    label: Option<&str>,
    handoff: Option<attachment::HandoffId>,
) -> Result<(), String> {
    let allowed = state
        .sessions
        .read()
        .unwrap()
        .get(&id)
        .map(|session| close_allowed(session, label, handoff));
    if allowed == Some(false) {
        log::warn!("pty_close refused id={id} by={label:?}: another view holds it or it is moving");
        return Err(format!("terminal {id} is shown by another window"));
    }
    // Detached drop: on Windows `ClosePseudoConsole` can block until conhost
    // drains, which would freeze this Tauri worker thread and stall IPC.
    match state.take(id) {
        Some(session) => {
            log::info!("pty closed id={id}");
            reap(id, session, "close");
        }
        None => log::debug!("pty_close: unknown id={id}"),
    }
    Ok(())
}

#[tauri::command]
pub fn pty_has_foreground_process(state: tauri::State<PtyState>, id: u32) -> Result<bool, String> {
    let sessions = state.sessions.read().unwrap();
    let session = sessions.get(&id).ok_or_else(|| {
        log::warn!("pty_has_foreground_process: unknown session id={id}");
        "no session".to_string()
    })?;
    let shell_pid = session.shell_pid;
    if shell_pid == 0 {
        return Ok(false);
    }
    Ok(foreground::shell_has_children(shell_pid))
}

// Foreground-only check for the renderer hibernation path: true while a job
// owns the tty (tcgetpgrp != shell pgid). Stricter and cheaper than
// pty_has_foreground_process, which counts background children too.
#[tauri::command]
pub fn pty_has_foreground_job(state: tauri::State<PtyState>, id: u32) -> Result<bool, String> {
    let sessions = state.sessions.read().unwrap();
    let session = sessions.get(&id).ok_or_else(|| {
        log::warn!("pty_has_foreground_job: unknown session id={id}");
        "no session".to_string()
    })?;
    let shell_pid = session.shell_pid;
    if shell_pid == 0 {
        return Ok(false);
    }
    #[cfg(unix)]
    {
        let leader = session
            .master
            .lock()
            .unwrap()
            .as_ref()
            .and_then(|master| master.process_group_leader());
        Ok(matches!(leader, Some(pid) if pid > 0 && pid as u32 != shell_pid))
    }
    #[cfg(windows)]
    {
        Ok(foreground::shell_has_children(shell_pid))
    }
}

// A fresh webview load orphans the previous frontend's sessions in this still
// running process; reap them on boot before any new tab spawns.
#[tauri::command]
pub fn pty_close_all(state: tauri::State<PtyState>) -> Result<usize, String> {
    let drained: Vec<(u32, Arc<Session>)> = {
        let mut sessions = state.sessions.write().unwrap();
        sessions.drain().collect()
    };
    let count = drained.len();
    for (id, session) in drained {
        state.hub.submit(Command::Unregister { id });
        reap(id, session, "close_all");
    }
    if count > 0 {
        log::info!("pty_close_all: reaped {count} orphaned session(s)");
    }
    Ok(count)
}

/// Opens (or reopens) this webview's output stream and returns the secret
/// that authorizes its `terax-pty` requests. Only the page's own frame can
/// invoke commands, so other frames and origins cannot read terminal output
/// even though the custom protocol is reachable from any frame. Reopening
/// supersedes the previous stream and detaches its terminals.
#[tauri::command]
pub async fn pty_prepare_handoff(
    state: tauri::State<'_, PtyState>,
    webview: tauri::Webview,
    handoff_id: String,
    ids: Vec<u32>,
    to: String,
) -> Result<Vec<PtyHandoffCheckpoint>, String> {
    let handoff_id = parse_handoff(&handoff_id)?;
    let started = Instant::now();
    let checkpoints = handoff::handoff_prepare(&state, handoff_id, &ids, webview.label(), &to)
        .inspect_err(|e| {
            log::warn!(
                "handoff prepare failed id={handoff_id} from={} to={to} pty_ids={ids:?}: {e}",
                webview.label()
            )
        })?;
    with_timing(&state, handoff_id, |timing| {
        timing.prepare = Some(started.elapsed());
    });
    log::debug!(
        "handoff prepare id={} from={} to={} pty_ids={:?} checkpoints={}",
        handoff_id,
        webview.label(),
        to,
        ids,
        checkpoints.len()
    );
    Ok(checkpoints
        .iter()
        .map(to_checkpoint_payload)
        .collect())
}

pub(crate) fn to_checkpoint_payload(frozen: &Frozen) -> PtyHandoffCheckpoint {
    PtyHandoffCheckpoint {
        pty_id: frozen.pty_id,
        checkpoint: frozen.checkpoint.to_string(),
        cols: frozen.cols,
        rows: frozen.rows,
        attach_token: frozen.token.to_string(),
    }
}

/// Freezes every live terminal a relay window hosts, one by one, for `to` to
/// adopt. A terminal that cannot be frozen is left attached where it was, so
/// one bad PTY never strands the rest.
pub(crate) fn rescue_prepare(
    state: &PtyState,
    from: &str,
    to: &str,
    handoff: u64,
) -> Vec<Frozen> {
    let ids: Vec<u32> = state
        .sessions
        .read()
        .unwrap()
        .iter()
        .filter(|(_, session)| {
            &*session.host() == from
                && session.attachment_phase() == attachment::AttachmentPhase::Attached
        })
        .map(|(id, _)| *id)
        .collect();
    let mut frozen = Vec::with_capacity(ids.len());
    for id in ids {
        let Ok(mut checkpoints) = handoff::handoff_prepare(state, handoff, &[id], from, to)
        else {
            log::warn!("rescue prepare skipped id={id} from={from} to={to}");
            continue;
        };
        // Remember before the detach that can race a window destroy: a shell
        // this rescue froze must survive the relay closing.
        state.rescues.lock().unwrap().insert(handoff);
        if let Err(error) = handoff::handoff_detach(state, handoff, &[id], from) {
            log::warn!("rescue detach failed id={id} from={from} to={to}: {error}");
            if let Err(rollback) = handoff::handoff_rollback(state, handoff, &[id]) {
                log::warn!("rescue rollback failed id={id}: {rollback}");
            }
            continue;
        }
        frozen.append(&mut checkpoints);
    }
    // A failed detach above rolled its one PTY back, and a rollback forgets
    // the whole handoff: remember it again for the PTYs that did freeze, or
    // they would die with the relay.
    if !frozen.is_empty() {
        state.rescues.lock().unwrap().insert(handoff);
    }
    frozen
}

/// Freezes a relay's live terminals for the same label to take back after its
/// page reloads. Nothing is emitted: the page asks for the set at boot, and
/// the relay window is destroyed and rebuilt as before.
pub(crate) fn park_prepare(state: &PtyState, label: &str, handoff: u64) -> Vec<Frozen> {
    // A set still waiting here belongs to a page that was replaced again
    // before it could commit it: it may have been taken, and even attached,
    // but no commit cleared it. Return those to the label so this park owns
    // every terminal under one handoff id, the only id the page can attach.
    let stale = state.parked.lock().unwrap().remove(label);
    if let Some(old) = stale {
        roll_back_uncommitted_park(state, label, &old);
    }
    // A handoff whose target is its own host is a park, so an `Attaching` one
    // is a page that attached the set and never committed. Finalize it to the
    // label, or this park would skip it and the destroy would reap it.
    reclaim_attaching_parks(state, label);
    let ids: Vec<u32> = state
        .sessions
        .read()
        .unwrap()
        .iter()
        .filter(|(_, session)| {
            &*session.host() == label
                && session.attachment_phase() == attachment::AttachmentPhase::Attached
        })
        .map(|(id, _)| *id)
        .collect();
    let mut frozen = Vec::with_capacity(ids.len());
    for id in ids {
        match handoff::prepare_park(state, handoff, &[id], label) {
            Ok(mut checkpoints) => frozen.append(&mut checkpoints),
            Err(error) => log::warn!("park prepare skipped id={id} label={label}: {error}"),
        }
    }
    if frozen.is_empty() {
        return frozen;
    }
    // Remember before detaching: the relay's destroy must spare a terminal
    // that is already Detached for this parked handoff.
    state.parked.lock().unwrap().insert(
        label.to_string(),
        Parked {
            handoff,
            frozen: frozen.clone(),
            at: Instant::now(),
        },
    );
    let mut kept = Vec::with_capacity(frozen.len());
    for entry in frozen {
        if let Err(error) = handoff::handoff_detach(state, handoff, &[entry.pty_id], label) {
            log::warn!(
                "park detach failed id={} label={label}: {error}",
                entry.pty_id
            );
            if let Err(rollback) = handoff::handoff_rollback(state, handoff, &[entry.pty_id]) {
                log::warn!("park rollback failed id={}: {rollback}", entry.pty_id);
            }
            continue;
        }
        kept.push(entry);
    }
    let mut parked = state.parked.lock().unwrap();
    if kept.is_empty() {
        parked.remove(label);
    } else {
        parked.insert(
            label.to_string(),
            Parked {
                handoff,
                frozen: kept.clone(),
                at: Instant::now(),
            },
        );
    }
    kept
}

/// A label's parked set for its page to take. The set stays recorded until
/// its handoff commits: a reload (or a boot that fails) between taking and
/// committing must still find it, or the rebuilt relay's destroy would reap
/// shells nobody has adopted yet.
pub(crate) fn take_parked(state: &PtyState, label: &str) -> Option<(u64, Vec<Frozen>)> {
    state
        .parked
        .lock()
        .unwrap()
        .get(label)
        .map(|parked| (parked.handoff, parked.frozen.clone()))
}

/// Drops a park's record once its handoff finished: committed, the label owns
/// the terminals normally again; rolled back, they are back on the label and
/// not parked. A later close of the label must behave as it did before the
/// park, so the record must not linger.
pub(crate) fn release_parked(state: &PtyState, handoff: u64) {
    let mut parked = state.parked.lock().unwrap();
    let label = parked
        .iter()
        .find(|(_, set)| set.handoff == handoff)
        .map(|(label, _)| label.clone());
    if let Some(label) = label {
        parked.remove(&label);
    }
}

/// Returns the terminals of a parked set that never committed back to its
/// label. One the page attached is in service again, so only the phases a
/// commit still owns are rolled back; anything already attached or gone is
/// left alone.
fn roll_back_uncommitted_park(state: &PtyState, label: &str, parked: &Parked) {
    for entry in &parked.frozen {
        // Clone the attachment before taking any handoff lock: rollback and
        // commit take the session map themselves.
        let attachment = {
            let sessions = state.sessions.read().unwrap();
            sessions
                .get(&entry.pty_id)
                .map(|session| session.attachment.read().unwrap().clone())
        };
        let Some(attachment) = attachment else {
            continue;
        };
        if attachment.handoff_id() != Some(parked.handoff) {
            continue;
        }
        match attachment.phase() {
            // The page attached the set but never committed it. Finalize the
            // attach to the label so the next park can freeze it again; a
            // rollback would see the attach as the retried rollback of a park
            // (its target is its own host) and change nothing.
            attachment::AttachmentPhase::Attaching => {
                if let Err(error) = handoff::handoff_commit(
                    state,
                    parked.handoff,
                    &[(entry.pty_id, attachment.token(), attachment.epoch())],
                ) {
                    log::warn!(
                        "park reclaim failed label={label} handoff={} id={}: {error}",
                        parked.handoff,
                        entry.pty_id
                    );
                }
            }
            attachment::AttachmentPhase::Preparing | attachment::AttachmentPhase::Detached => {
                if let Err(error) =
                    handoff::handoff_rollback(state, parked.handoff, &[entry.pty_id])
                {
                    log::warn!(
                        "park rollback failed label={label} handoff={} id={}: {error}",
                        parked.handoff,
                        entry.pty_id
                    );
                }
            }
            // Already committed (a stale record) or gone: leave it alone.
            _ => {}
        }
    }
}

/// Commits every self-targeted handoff still `Attaching` under `label`, so a
/// page that attached a parked set and never committed leaves the terminals
/// attachable instead of `Attaching`, where a park and a destroy both skip
/// them. Lock-free between reading the sessions and each commit: a commit
/// takes the session map itself.
fn reclaim_attaching_parks(state: &PtyState, label: &str) {
    let attaching: Vec<(u32, u64, u64, u64)> = state
        .sessions
        .read()
        .unwrap()
        .iter()
        .filter_map(|(id, session)| {
            let attachment = session.attachment.read().unwrap();
            if attachment.phase() != attachment::AttachmentPhase::Attaching
                || attachment.host().as_ref() != label
                || attachment.handoff_to().as_deref() != Some(label)
            {
                return None;
            }
            let handoff = attachment.handoff_id()?;
            Some((*id, handoff, attachment.token(), attachment.epoch()))
        })
        .collect();
    for (id, handoff, token, epoch) in attaching {
        if let Err(error) = handoff::handoff_commit(state, handoff, &[(id, token, epoch)]) {
            log::warn!("park reclaim failed label={label} handoff={handoff} id={id}: {error}");
        }
    }
}

/// Returns a set nobody took to its label `grace` after it was parked, so the
/// ordinary retire path can rescue or close it exactly as before.
pub(crate) fn expire_parked(state: &PtyState, label: &str, grace: Duration) -> bool {
    let stale = {
        let mut parked = state.parked.lock().unwrap();
        match parked.get(label) {
            Some(set) if set.at.elapsed() >= grace => parked.remove(label),
            _ => None,
        }
    };
    let Some(stale) = stale else {
        return false;
    };
    log::warn!(
        "parked expired label={label} handoff={} n={}",
        stale.handoff,
        stale.frozen.len()
    );
    roll_back_uncommitted_park(state, label, &stale);
    true
}

/// The labels holding a parked set, for the reaper's sweep of parks whose
/// session is gone because the device never came back.
pub(crate) fn parked_labels(state: &PtyState) -> Vec<String> {
    state.parked.lock().unwrap().keys().cloned().collect()
}

/// Closes a label's parked set for good: its shells are killed instead of
/// waiting for a page that may never return.
pub(crate) fn close_parked(state: &PtyState, label: &str) -> usize {
    let Some(parked) = state.parked.lock().unwrap().remove(label) else {
        return 0;
    };
    state.handoffs.lock().unwrap().remove(&parked.handoff);
    let mut closed = 0;
    for entry in &parked.frozen {
        if let Some(session) = state.take(entry.pty_id) {
            reap(entry.pty_id, session, "parked");
            closed += 1;
        }
    }
    log::info!(
        "parked closed label={label} handoff={} n={closed}",
        parked.handoff
    );
    closed
}

/// Kills a rescue's frozen terminals when nobody adopted them and the window
/// they came from is already gone: there is nothing left to attach them to, so
/// they die exactly as an ordinary window destroy would have killed them.
pub(crate) fn close_frozen(state: &PtyState, handoff: u64, ids: &[u32]) {
    state.rescues.lock().unwrap().remove(&handoff);
    state.handoffs.lock().unwrap().remove(&handoff);
    for id in ids {
        if let Some(session) = state.take(*id) {
            reap(*id, session, "rescue failed for a closed window");
        }
    }
}

/// Returns a rescue's frozen terminals to their relay. The replays are not
/// needed: the relay is about to close, so only the process must survive.
pub(crate) fn rescue_rollback(state: &PtyState, handoff: u64, ids: &[u32]) {
    if ids.is_empty() {
        state.rescues.lock().unwrap().remove(&handoff);
        return;
    }
    if let Err(error) = handoff::handoff_rollback(state, handoff, ids) {
        log::warn!("rescue rollback failed id={handoff} pty_ids={ids:?}: {error}");
    }
}

#[tauri::command]
pub async fn pty_detach(
    state: tauri::State<'_, PtyState>,
    webview: tauri::Webview,
    handoff_id: String,
    ids: Vec<u32>,
) -> Result<(), String> {
    let handoff_id = parse_handoff(&handoff_id)?;
    let started = Instant::now();
    let result = handoff::handoff_detach(&state, handoff_id, &ids, webview.label());
    if result.is_ok() {
        let elapsed = started.elapsed();
        with_timing(&state, handoff_id, |timing| {
            timing.detach = Some(elapsed);
            timing.detached_at = Some(Instant::now());
        });
    }
    if let Err(e) = &result {
        log::warn!(
            "handoff detach failed id={handoff_id} from={} pty_ids={ids:?}: {e}",
            webview.label()
        );
    }
    log::debug!(
        "handoff detach id={} from={} pty_ids={:?} result={:?}",
        handoff_id,
        webview.label(),
        ids,
        result.as_ref().map(|_| ()).map_err(|e| e.as_str())
    );
    result
}

/// Rebuilds a terminal whose output delivery failed (bytes lost in transit,
/// a refused acknowledgement) without restarting its shell: returns the
/// retained history and rebases the output stream right after it, the same
/// snapshot a window move uses. Only the window the PTY is attached to, with
/// its current lease, may ask.
#[tauri::command]
pub async fn pty_resync(
    state: tauri::State<'_, PtyState>,
    webview: tauri::Webview,
    id: u32,
    token: u64,
    epoch: u64,
) -> Result<PtyReplayPayload, String> {
    let session = state
        .sessions
        .read()
        .unwrap()
        .get(&id)
        .cloned()
        .ok_or_else(|| "no session".to_string())?;
    if !session.authorizes(webview.label(), token, epoch) {
        log::warn!("pty_resync: unauthorized id={id} by={}", webview.label());
        return Err("pty_resync: not the active attachment".to_string());
    }
    // Hold delivery first, then rebase: a byte past the rebase must never
    // reach the receiver being replaced.
    let (reply, held) = tokio::sync::oneshot::channel();
    state.hub.submit(Command::ResyncEntry {
        id,
        label: Arc::from(webview.label()),
        reply: Box::new(move |ok| {
            let _ = reply.send(ok);
        }),
    });
    if !held.await.unwrap_or(false) {
        return Err("pty_resync: this terminal's stream is not served here".to_string());
    }
    let (events, stream_offset) = session.snapshot_for_handoff().map_err(|error| {
        log::warn!("pty_resync id={id} failed: {error:?}");
        "terminal history is unavailable; reopen this terminal".to_string()
    })?;
    let (cols, rows) = session.size();
    log::info!("pty_resync id={id} offset={stream_offset}");
    Ok(to_replay_payload(handoff::Replay {
        pty_id: id,
        cols,
        rows,
        token,
        epoch,
        stream_offset,
        events,
    }))
}

/// This window starts showing these terminals. It takes each one's lease
/// (the previous view's writes and resizes are refused from now on) and gets
/// back the history to rebuild the view from; live output follows from where
/// that history ends, with no gap and no repeat. Nothing about the shell
/// changes, so a view of a terminal another window shows simply moves it.
#[tauri::command]
pub async fn pty_view(
    state: tauri::State<'_, PtyState>,
    webview: tauri::Webview,
    ids: Vec<u32>,
) -> Result<Vec<PtyReplayPayload>, String> {
    view_ptys(&state, webview.label(), &ids)
        .await
        .inspect_err(|e| log::warn!("pty_view by={} pty_ids={ids:?}: {e}", webview.label()))
}

pub(crate) async fn view_ptys(
    state: &PtyState,
    label: &str,
    ids: &[u32],
) -> Result<Vec<PtyReplayPayload>, String> {
    let label: Arc<str> = Arc::from(label);
    // Validate and take the leases first, all or nothing.
    let targets = {
        let sessions = state.sessions.read().unwrap();
        ids.iter()
            .map(|id| sessions.get(id).cloned().ok_or_else(|| format!("no terminal {id}")))
            .collect::<Result<Vec<_>, _>>()?
    };
    if let Some((id, _)) = ids
        .iter()
        .zip(&targets)
        .find(|(_, session)| session.attachment_phase() != attachment::AttachmentPhase::Attached)
    {
        return Err(format!("terminal {id} is being moved"));
    }
    // Hold delivery to the new label before the snapshot rebases the stream,
    // as `pty_resync` does: no byte past the rebase may reach an old receiver.
    for id in ids {
        state.hub.submit(Command::RebindEntry {
            id: *id,
            label: label.clone(),
        });
        let (reply, held) = tokio::sync::oneshot::channel();
        state.hub.submit(Command::ResyncEntry {
            id: *id,
            label: label.clone(),
            reply: Box::new(move |ok| {
                let _ = reply.send(ok);
            }),
        });
        if !held.await.unwrap_or(false) {
            return Err(format!("terminal {id} has no output stream"));
        }
    }
    let replays = handoff::handoff_view(state, ids, &label)?;
    log::info!("pty_view by={label} pty_ids={ids:?}");
    Ok(replays.into_iter().map(to_replay_payload).collect())
}

/// This window stops showing these terminals. Their shells keep running and
/// their output waits for the next view; the lease stays until one takes it.
#[tauri::command]
pub fn pty_view_drop(state: tauri::State<'_, PtyState>, webview: tauri::Webview, ids: Vec<u32>) {
    state.hub.submit(Command::DropView {
        label: Arc::from(webview.label()),
        ids,
    });
}

#[tauri::command]
pub async fn pty_attach(
    state: tauri::State<'_, PtyState>,
    webview: tauri::Webview,
    handoff_id: String,
    ids: Vec<u32>,
) -> Result<Vec<PtyReplayPayload>, String> {
    let handoff_id = parse_handoff(&handoff_id)?;
    let started = Instant::now();
    with_timing(&state, handoff_id, |timing| {
        timing.attached_at = Some(started);
    });
    let replays =
        handoff::handoff_attach(&state, handoff_id, &ids, webview.label()).inspect_err(|e| {
            log::warn!(
                "handoff attach failed id={handoff_id} to={} pty_ids={ids:?}: {e}",
                webview.label()
            )
        })?;
    let elapsed = started.elapsed();
    with_timing(&state, handoff_id, |timing| {
        timing.attach = Some(elapsed);
        timing.attached_ended_at = Some(Instant::now());
    });
    log::debug!(
        "handoff attach id={} to={} pty_ids={:?} replays={}",
        handoff_id,
        webview.label(),
        ids,
        replays.len()
    );
    for id in &ids {
        state.hub.submit(Command::RebindEntry {
            id: *id,
            label: Arc::from(webview.label()),
        });
    }
    Ok(replays.into_iter().map(to_replay_payload).collect())
}

#[tauri::command]
pub async fn pty_commit_handoff(
    state: tauri::State<'_, PtyState>,
    webview: tauri::Webview,
    handoff_id: String,
    leases: Vec<PtyLeaseAck>,
) -> Result<(), String> {
    let handoff_id = parse_handoff(&handoff_id)?;
    let leases = parse_leases(&leases)?;
    for (id, _, _) in &leases {
        let session = state
            .sessions
            .read()
            .unwrap()
            .get(id)
            .cloned()
            .ok_or_else(|| format!("no terminal {id}"))?;
        // The source window drives the transaction and commits it after the
        // target attached, by which point the host is already the target.
        let caller_owns = {
            let attachment = session.attachment.read().unwrap();
            &*attachment.host() == webview.label()
                || (attachment.handoff_id() == Some(handoff_id)
                    && attachment.handoff_from().as_deref() == Some(webview.label()))
        };
        if !caller_owns {
            log::warn!(
                "handoff commit refused id={handoff_id} by={} pty={id}: host is {}",
                webview.label(),
                session.host()
            );
            return Err(format!("terminal {id} is not attached to this window"));
        }
    }
    log::debug!(
        "handoff commit id={} by={} leases={:?}",
        handoff_id,
        webview.label(),
        leases.iter().map(|(id, _, _)| *id).collect::<Vec<_>>()
    );
    let started = Instant::now();
    let result = handoff::handoff_commit(&state, handoff_id, &leases)
        .inspect_err(|e| log::warn!("handoff commit failed id={handoff_id}: {e}"));
    if result.is_ok() {
        log_handoff_timing(&state, handoff_id, started);
    }
    result
}

/// One line per live handoff, written by the commit: where a person waits is
/// the move between detach and attach, which no single call can see.
fn log_handoff_timing(state: &PtyState, handoff: u64, commit_started: Instant) {
    let Some(timing) = state.handoffs.lock().unwrap().remove(&handoff) else {
        return;
    };
    // Only a source-driven move has a prepare step; a rescue attach is timed
    // by its step lines instead.
    let Some(prepare) = timing.prepare else {
        return;
    };
    let ms = |value: Option<Duration>| value.map(|value| value.as_millis()).unwrap_or(0);
    let moved = timing
        .detached_at
        .zip(timing.attached_at)
        .map(|(detached, attached)| attached.saturating_duration_since(detached));
    let ack = timing
        .attached_ended_at
        .map(|ended| commit_started.saturating_duration_since(ended));
    log::info!(
        "handoff timing id={handoff} prepare={}ms detach={}ms moved={}ms attach={}ms ack={}ms commit={}ms",
        ms(Some(prepare)),
        ms(timing.detach),
        ms(moved),
        ms(timing.attach),
        ms(ack),
        ms(Some(commit_started.elapsed())),
    );
}

#[tauri::command]
pub async fn pty_rollback_handoff(
    state: tauri::State<'_, PtyState>,
    webview: tauri::Webview,
    handoff_id: String,
    ids: Vec<u32>,
) -> Result<Vec<PtyReplayPayload>, String> {
    let handoff_id = parse_handoff(&handoff_id)?;
    for id in &ids {
        let session = state
            .sessions
            .read()
            .unwrap()
            .get(id)
            .cloned()
            .ok_or_else(|| format!("no terminal {id}"))?;
        if session.host().as_ref() != webview.label()
            && session.attachment.read().unwrap().handoff_id() != Some(handoff_id)
        {
            log::warn!(
                "handoff rollback refused id={handoff_id} by={} pty={id}: host is {}",
                webview.label(),
                session.host()
            );
            return Err(format!("terminal {id} does not belong to this handoff"));
        }
    }
    log::warn!(
        "handoff rollback id={} by={} pty_ids={:?}",
        handoff_id,
        webview.label(),
        ids
    );
    let replays = handoff::handoff_rollback(&state, handoff_id, &ids).inspect_err(|e| {
        log::warn!("handoff rollback failed id={handoff_id} pty_ids={ids:?}: {e}")
    })?;
    state.handoffs.lock().unwrap().remove(&handoff_id);
    for id in &ids {
        let host = state
            .sessions
            .read()
            .unwrap()
            .get(id)
            .map(|session| session.host());
        if let Some(host) = host {
            state.hub.submit(Command::RebindEntry {
                id: *id,
                label: host,
            });
        }
    }
    Ok(replays.into_iter().map(to_replay_payload).collect())
}

#[tauri::command]
pub async fn pty_stream_open(
    webview: tauri::Webview,
    state: tauri::State<'_, PtyState>,
) -> Result<String, String> {
    let token = hub::os_token().map_err(|reason| {
        log::error!("pty_stream_open refused: {reason}");
        reason.to_string()
    })?;
    let (reply, result) = tokio::sync::oneshot::channel();
    state.hub.submit(Command::OpenStream {
        label: Arc::from(webview.label()),
        token,
        epoch: 0,
        reply: Box::new(move |result_value| {
            let _ = reply.send(result_value);
        }),
    });
    result
        .await
        .map_err(|_| "PTY stream is unavailable".to_string())?
        .map_err(|reason| {
            log::error!("pty_stream_open refused: {reason}");
            reason.to_string()
        })?;
    Ok(format!("{token:016x}"))
}

/// Reports which presentation class terminals are in. Called only when a
/// class changes; unknown ids are ignored (the terminal may have just closed).
///
/// This stays `async`, off the main thread, but async commands run on a
/// multi-threaded runtime and two reports can be applied in either order.
/// `seq` is the page's counter of reports (it only grows): a terminal ignores
/// any report not newer than the last one that named it, so the final class
/// is always the latest one sent. Making the command synchronous would order
/// arrivals only if the webview delivered separate requests in order, and
/// would put every report on the main thread for nothing.
#[tauri::command]
pub async fn pty_set_presentation(
    webview: tauri::Webview,
    state: tauri::State<'_, PtyState>,
    ids: Vec<u32>,
    class: PresentationClass,
    seq: u64,
) -> Result<(), String> {
    check_presentation_batch(&ids)?;
    state.hub.submit(Command::SetPresentation {
        label: Arc::from(webview.label()),
        ids,
        class,
        seq,
    });
    Ok(())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PtyDiagnostics {
    host_pid: u32,
    host_rss_bytes: Option<u64>,
    hub: hub::HubDiagnostics,
    sessions: Vec<PtySessionDiagnostics>,
}

#[derive(serde::Serialize)]
struct PtySessionDiagnostics {
    id: u32,
    #[serde(flatten)]
    output: session::OutputDiagnostics,
}

#[tauri::command]
pub fn pty_diagnostics(state: tauri::State<PtyState>) -> PtyDiagnostics {
    let host_pid = std::process::id();
    let sessions = state
        .sessions
        .read()
        .unwrap()
        .iter()
        .map(|(id, session)| PtySessionDiagnostics {
            id: *id,
            output: session.diagnostics(),
        })
        .collect();
    PtyDiagnostics {
        host_pid,
        host_rss_bytes: crate::modules::proc::rss::rss_bytes(host_pid),
        hub: state.hub.diagnostics(),
        sessions,
    }
}

#[tauri::command]
pub fn pty_session_shell(
    state: tauri::State<PtyState>,
    webview: tauri::Webview,
    id: u32,
) -> Result<String, String> {
    let sessions = state.sessions.read().unwrap();
    let session = sessions.get(&id).ok_or("no session")?;
    if &*session.host() != webview.label() {
        return Err("session belongs to another webview".into());
    }
    Ok(session.shell_program.clone())
}

#[tauri::command]
pub fn pty_shell_name() -> String {
    shell_init::detect_shell_name()
}

#[tauri::command]
pub fn pty_list_shells() -> Vec<shell_init::ShellInfo> {
    shell_init::list_shells()
}

/// Identifies this process's PTY id space, so a saved layout never claims a
/// shell whose id was reused by a later launch.
#[tauri::command]
pub fn pty_instance_id(state: tauri::State<PtyState>) -> String {
    state.instance_id.to_string()
}

#[cfg(all(test, unix))]
mod tests {
    use super::session::{spawn_with, Host};
    use super::*;
    use portable_pty::CommandBuilder;
    use std::time::{Duration, Instant};

    fn open(state: &Arc<PtyState>, id: u32, owner: &str) -> Arc<Session> {
        open_in_pane(state, id, owner, None)
    }

    fn open_in_pane(
        state: &Arc<PtyState>,
        id: u32,
        owner: &str,
        pane_id: Option<u32>,
    ) -> Arc<Session> {
        let reaper = state.clone();
        let session = spawn_with(
            Host {
                id,
                token: id as u64,
                owner: Arc::from(owner),
                hub: state.hub.clone(),
                class: PresentationClass::Hidden,
                signal: Arc::new(|_| {}),
                notify: Arc::new(|_| {}),
                pane_id,
                link: agent_detect::AgentLink::new(),
                facts: std::sync::Arc::new(super::facts::TerminalFacts::default()),
                facts_changed: {
                    let state = state.clone();
                    std::sync::Arc::new(move || state.note_facts_changed())
                },
                reap: Box::new(move || {
                    if let Some(session) = reaper.take(id) {
                        session::drop_session(session);
                    }
                }),
                colors: None,
            },
            PtySize::default(),
            || {
                let mut command = CommandBuilder::new("/bin/sh");
                command.arg("-c");
                command.arg("sleep 30");
                Ok(command)
            },
        )
        .unwrap();
        state.sessions.write().unwrap().insert(id, session.clone());
        session
    }

    fn wait_for(what: &str, condition: impl Fn() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while !condition() {
            assert!(Instant::now() < deadline, "timed out waiting for {what}");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[test]
    fn pty_write_uses_attachment_host_not_the_callers_webview_label() {
        let state = Arc::new(PtyState::default());
        let session = open(&state, 1, "main");
        let token = session.attachment_token_for_test();
        assert!(session.authorizes("main", token, 0));
        assert!(!session.authorizes("space-a", token, 0));
        assert!(!session.authorizes("main", token + 1, 0));
        assert!(!session.authorizes("main", token, 1));
    }

    #[test]
    fn window_destroyed_during_handoff_does_not_kill_the_session() {
        let state = Arc::new(PtyState::default());
        let session = open(&state, 1, "main");
        handoff::handoff_prepare(&state, 1, &[1], "main", "space-a").expect("prepare");
        assert_eq!(
            cleanup_webview(&state, "main", CleanupReason::WindowDestroyed),
            0
        );
        assert!(state.sessions.read().unwrap().contains_key(&1));
        assert!(!session.queue_closed());
        let _ = cleanup_webview(&state, "main", CleanupReason::AppShutdown);
        wait_for("shutdown to reap the frozen session", || {
            !state.sessions.read().unwrap().contains_key(&1)
        });
    }

    #[test]
    fn closing_a_terminal_mid_handoff_needs_its_handoff_id() {
        let state = Arc::new(PtyState::default());
        let _session = open(&state, 1, "main");
        handoff::handoff_prepare(&state, 7, &[1], "main", "space-a").expect("prepare");
        handoff::handoff_detach(&state, 7, &[1], "main").expect("detach");

        // The source view tearing down must not kill the moving process.
        assert!(close_session(&state, 1, None, None).is_err());
        assert!(close_session(&state, 1, None, Some(8)).is_err());
        assert!(state.sessions.read().unwrap().contains_key(&1));

        // The owning transaction may still abort and close it.
        close_session(&state, 1, None, Some(7)).expect("close by owning handoff");
        assert!(!state.sessions.read().unwrap().contains_key(&1));
    }

    #[test]
    fn closing_an_attached_terminal_is_unconditional() {
        let state = Arc::new(PtyState::default());
        let _session = open(&state, 1, "main");
        close_session(&state, 1, None, None).expect("close");
        assert!(!state.sessions.read().unwrap().contains_key(&1));
        // Unknown ids stay a no-op.
        close_session(&state, 99, None, None).expect("unknown id");
    }

    #[test]
    fn presentation_batches_are_bounded_at_the_boundary() {
        assert!(check_presentation_batch(&[]).is_ok());
        assert!(check_presentation_batch(&vec![1; MAX_PRESENTATION_BATCH]).is_ok());
        assert!(check_presentation_batch(&vec![1; MAX_PRESENTATION_BATCH + 1]).is_err());
    }

    #[test]
    fn reloading_a_page_stops_its_terminals_streaming_but_leaves_them_for_pty_close_all() {
        let state = Arc::new(PtyState::default());
        let main = open(&state, 1, "main");
        let other = open(&state, 2, "settings");
        state.reset_webview("main");
        wait_for("main's output to close", || main.queue_closed());
        assert!(!other.queue_closed());
        // Both sessions are still registered: only pty_close_all reaps them.
        assert_eq!(state.sessions.read().unwrap().len(), 2);
        for id in [1, 2] {
            if let Some(session) = state.take(id) {
                reap(id, session, "test cleanup");
            }
        }
    }

    #[test]
    fn a_pane_resolves_to_its_newest_live_terminal_only() {
        let state = Arc::new(PtyState::default());
        let first = open_in_pane(&state, 1, "main", Some(7));
        let other = open_in_pane(&state, 2, "main", Some(8));
        let unbound = open(&state, 3, "main");
        assert_eq!(state.pane_target(7).map(|t| t.pty_id), Some(1));
        assert_eq!(state.pane_target(8).map(|t| t.pty_id), Some(2));
        assert!(state.pane_target(9).is_none());

        // A respawn in the same pane wins over the older terminal.
        let respawn = open_in_pane(&state, 4, "main", Some(7));
        let target = state.pane_target(7).unwrap();
        assert_eq!(target.pty_id, 4);
        assert_eq!(&*target.host, "main");
        assert!(std::sync::Arc::ptr_eq(&target.link, &respawn.link));

        // A closed or finished terminal is no longer reachable.
        drop(state.take(4));
        assert_eq!(state.pane_target(7).map(|t| t.pty_id), Some(1));
        first.finished.store(true, Ordering::Release);
        assert!(state.pane_target(7).is_none());
        let _ = (other, unbound);
        for id in [1, 2, 3] {
            if let Some(session) = state.take(id) {
                reap(id, session, "test cleanup");
            }
        }
    }

    #[test]
    fn destroying_a_webview_closes_exactly_its_terminals() {
        let state = Arc::new(PtyState::default());
        let doomed = open(&state, 1, "main");
        let survivor = open(&state, 2, "settings");
        let pid = doomed.shell_pid as i32;
        drop(doomed);
        state.destroy_webview("main");
        assert!(state.sessions.read().unwrap().get(&1).is_none());
        assert!(state.sessions.read().unwrap().get(&2).is_some());
        wait_for("the shell to be killed", || unsafe {
            let mut status = 0;
            libc::waitpid(pid, &mut status, libc::WNOHANG) == pid || libc::kill(pid, 0) != 0
        });
        assert!(!survivor.queue_closed());
        if let Some(session) = state.take(2) {
            reap(2, session, "test cleanup");
        }
    }

    #[test]
    fn destroying_a_space_window_keeps_the_shells_it_froze_for_main() {
        let state = Arc::new(PtyState::default());
        let session = open(&state, 1, "space-a");
        let frozen = rescue_prepare(&state, "space-a", "main", 41);
        assert_eq!(frozen.len(), 1, "the window's shell is frozen for main");
        // The Destroyed hook runs the rescue before this cleanup, exactly as
        // the relay path does, so the window's own destroy spares them.
        assert_eq!(
            cleanup_webview(&state, "space-a", CleanupReason::WindowDestroyed),
            0
        );
        assert!(state.sessions.read().unwrap().contains_key(&1));
        assert!(!session.queue_closed());
        let _ = cleanup_webview(&state, "space-a", CleanupReason::AppShutdown);
        wait_for("shutdown to reap the rescued session", || {
            !state.sessions.read().unwrap().contains_key(&1)
        });
    }

    #[test]
    fn a_rescue_nobody_adopted_dies_with_the_closed_window() {
        let state = Arc::new(PtyState::default());
        let session = open(&state, 1, "space-a");
        let frozen = rescue_prepare(&state, "space-a", "main", 42);
        assert_eq!(frozen.len(), 1);
        assert_eq!(
            cleanup_webview(&state, "space-a", CleanupReason::WindowDestroyed),
            0
        );
        assert!(state.sessions.read().unwrap().contains_key(&1));
        // No main answered in time: the shells die as a plain destroy would
        // have killed them, instead of running invisibly forever.
        close_frozen(
            &state,
            42,
            &frozen.iter().map(|entry| entry.pty_id).collect::<Vec<_>>(),
        );
        assert!(state.sessions.read().unwrap().get(&1).is_none());
        wait_for("the shell to be killed", || session.queue_closed());
    }

    #[test]
    fn rescue_freezes_only_the_relays_live_terminals() {
        let state = Arc::new(PtyState::default());
        let one = open(&state, 1, "remote-x");
        let two = open(&state, 2, "remote-x");
        let other = open(&state, 3, "main");
        let mut frozen = rescue_prepare(&state, "remote-x", "main", 9);
        frozen.sort_by_key(|checkpoint| checkpoint.pty_id);
        assert_eq!(
            frozen
                .iter()
                .map(|checkpoint| checkpoint.pty_id)
                .collect::<Vec<_>>(),
            vec![1, 2]
        );
        assert_eq!(
            one.attachment_phase(),
            super::attachment::AttachmentPhase::Detached
        );
        assert_eq!(
            two.attachment_phase(),
            super::attachment::AttachmentPhase::Detached
        );
        assert_eq!(
            other.attachment_phase(),
            super::attachment::AttachmentPhase::Attached
        );
        assert_eq!(&*other.host(), "main");
    }

    #[test]
    fn a_rescued_terminal_survives_its_relay_closing() {
        let state = Arc::new(PtyState::default());
        let one = open(&state, 1, "remote-x");
        let two = open(&state, 2, "remote-x");
        let frozen = rescue_prepare(&state, "remote-x", "main", 9);
        assert_eq!(frozen.len(), 2);

        assert_eq!(
            cleanup_webview(&state, "remote-x", CleanupReason::WindowDestroyed),
            0
        );
        assert!(state.sessions.read().unwrap().contains_key(&1));
        assert!(state.sessions.read().unwrap().contains_key(&2));
        assert!(!one.queue_closed());
        assert!(!two.queue_closed());

        let replays = handoff::handoff_attach(&state, 9, &[1, 2], "main").expect("attach");
        assert_eq!(replays.len(), 2);
        assert_eq!(&*one.host(), "main");
        assert_eq!(&*two.host(), "main");
    }

    #[test]
    fn a_rolled_back_rescue_returns_the_terminals_to_the_relay() {
        let state = Arc::new(PtyState::default());
        let one = open(&state, 1, "remote-x");
        let frozen = rescue_prepare(&state, "remote-x", "main", 9);
        assert_eq!(frozen.len(), 1);
        assert_eq!(
            one.attachment_phase(),
            super::attachment::AttachmentPhase::Detached
        );

        rescue_rollback(&state, 9, &[1]);
        assert_eq!(
            one.attachment_phase(),
            super::attachment::AttachmentPhase::Attached
        );
        assert_eq!(&*one.host(), "remote-x");
        assert!(!state.rescues.lock().unwrap().contains(&9));
    }

    #[test]
    fn parked_terminals_survive_the_relay_destroy_and_only_their_label_takes_them() {
        let state = Arc::new(PtyState::default());
        let one = open(&state, 1, "remote-x");
        let other = open(&state, 2, "main");
        let frozen = park_prepare(&state, "remote-x", 9);
        assert_eq!(frozen.len(), 1);
        assert_eq!(
            one.attachment_phase(),
            super::attachment::AttachmentPhase::Detached
        );

        // The relay window is destroyed and rebuilt for the reload.
        assert_eq!(
            cleanup_webview(&state, "remote-x", CleanupReason::WindowDestroyed),
            0
        );
        assert!(state.sessions.read().unwrap().contains_key(&1));
        assert!(!one.queue_closed());
        assert!(!other.queue_closed());

        // The rebuilt relay loads its page under the same label. That must
        // not end the parked terminal's reader, or it comes back mute.
        cleanup_webview(&state, "remote-x", CleanupReason::Navigation);
        assert!(!one.queue_closed());

        // Another label can never take them.
        assert!(take_parked(&state, "remote-y").is_none());
        let (handoff, taken) = take_parked(&state, "remote-x").expect("parked set");
        assert_eq!(handoff, 9);
        assert_eq!(
            taken.iter().map(|entry| entry.pty_id).collect::<Vec<_>>(),
            vec![1]
        );
        // Still recorded until the page commits it: a reload in between
        // takes the same set again instead of losing it.
        let (again, again_taken) = take_parked(&state, "remote-x").expect("still parked");
        assert_eq!(again, 9);
        assert_eq!(again_taken.len(), 1);

        // The new page attaches it to the label it already owned.
        let replays = handoff::handoff_attach(&state, 9, &[1], "remote-x").expect("attach");
        assert_eq!(replays.len(), 1);
        assert_eq!(&*one.host(), "remote-x");
    }

    #[test]
    fn a_park_nobody_takes_rolls_back_before_the_ordinary_retire() {
        let state = Arc::new(PtyState::default());
        let one = open(&state, 1, "remote-x");
        assert_eq!(park_prepare(&state, "remote-x", 9).len(), 1);

        // Still inside the grace: the set stays parked.
        assert!(!expire_parked(&state, "remote-x", Duration::from_secs(60)));
        assert_eq!(
            one.attachment_phase(),
            super::attachment::AttachmentPhase::Detached
        );

        // Grace passed: back to the label, then the existing rescue path.
        assert!(expire_parked(&state, "remote-x", Duration::ZERO));
        assert_eq!(
            one.attachment_phase(),
            super::attachment::AttachmentPhase::Attached
        );
        assert_eq!(&*one.host(), "remote-x");
        assert!(take_parked(&state, "remote-x").is_none());
        assert_eq!(rescue_prepare(&state, "remote-x", "main", 11).len(), 1);
    }

    #[test]
    fn a_taken_park_survives_a_reload_before_it_attaches() {
        let state = Arc::new(PtyState::default());
        let one = open(&state, 1, "remote-x");
        assert_eq!(park_prepare(&state, "remote-x", 9).len(), 1);
        assert_eq!(
            cleanup_webview(&state, "remote-x", CleanupReason::WindowDestroyed),
            0
        );

        // The new page takes the set, then reloads again before attaching.
        assert!(take_parked(&state, "remote-x").is_some());
        assert_eq!(park_prepare(&state, "remote-x", 10).len(), 1);
        assert_eq!(
            cleanup_webview(&state, "remote-x", CleanupReason::WindowDestroyed),
            0
        );
        assert!(state.sessions.read().unwrap().contains_key(&1));
        assert!(!one.queue_closed());

        let (handoff, taken) = take_parked(&state, "remote-x").expect("re-parked set");
        assert_eq!(handoff, 10);
        assert_eq!(taken.len(), 1);
        let replays = handoff::handoff_attach(&state, 10, &[1], "remote-x").expect("attach");
        assert_eq!(replays.len(), 1);
    }

    #[test]
    fn a_taken_park_that_attached_survives_a_reload_before_the_commit() {
        let state = Arc::new(PtyState::default());
        let one = open(&state, 1, "remote-x");
        assert_eq!(park_prepare(&state, "remote-x", 9).len(), 1);
        assert_eq!(
            cleanup_webview(&state, "remote-x", CleanupReason::WindowDestroyed),
            0
        );

        // The page took the set and attached it, but has not committed yet.
        assert!(take_parked(&state, "remote-x").is_some());
        handoff::handoff_attach(&state, 9, &[1], "remote-x").expect("attach");
        assert_eq!(
            one.attachment_phase(),
            super::attachment::AttachmentPhase::Attaching
        );

        // A reload now must take the attached set back and re-park it, not
        // leave the rebuilt relay to reap it.
        assert_eq!(park_prepare(&state, "remote-x", 10).len(), 1);
        assert_eq!(
            cleanup_webview(&state, "remote-x", CleanupReason::WindowDestroyed),
            0
        );
        assert!(state.sessions.read().unwrap().contains_key(&1));
        assert!(!one.queue_closed());

        let (handoff, _) = take_parked(&state, "remote-x").expect("re-parked set");
        assert_eq!(handoff, 10);
        handoff::handoff_attach(&state, 10, &[1], "remote-x").expect("attach again");
    }

    #[test]
    fn finishing_a_park_releases_it_so_later_closes_are_ordinary() {
        let state = Arc::new(PtyState::default());
        let one = open(&state, 1, "remote-x");
        assert_eq!(park_prepare(&state, "remote-x", 9).len(), 1);
        assert_eq!(
            cleanup_webview(&state, "remote-x", CleanupReason::WindowDestroyed),
            0
        );
        assert!(take_parked(&state, "remote-x").is_some());
        handoff::handoff_attach(&state, 9, &[1], "remote-x").expect("attach");
        let (token, epoch) = {
            let attachment = one.attachment.read().unwrap();
            (attachment.token(), attachment.epoch())
        };
        handoff::handoff_commit(&state, 9, &[(1, token, epoch)]).expect("commit");

        assert!(
            take_parked(&state, "remote-x").is_none(),
            "a committed set is no longer parked"
        );
        // The relay closing now is the ordinary close it was before the park.
        assert_eq!(
            cleanup_webview(&state, "remote-x", CleanupReason::WindowDestroyed),
            1
        );
        assert!(state.sessions.read().unwrap().get(&1).is_none());
    }

    #[test]
    fn a_rolled_back_park_stays_on_the_label_and_is_no_longer_parked() {
        let state = Arc::new(PtyState::default());
        let one = open(&state, 1, "remote-x");
        assert_eq!(park_prepare(&state, "remote-x", 9).len(), 1);
        assert_eq!(
            cleanup_webview(&state, "remote-x", CleanupReason::WindowDestroyed),
            0
        );
        assert!(take_parked(&state, "remote-x").is_some());
        handoff::handoff_attach(&state, 9, &[1], "remote-x").expect("attach");
        // A park's target is its own host, so a rollback of the attached set
        // is the retried-rollback branch: the terminal keeps its lease on the
        // label and only the parked record goes away.
        handoff::handoff_rollback(&state, 9, &[1]).expect("rollback");

        assert!(take_parked(&state, "remote-x").is_none());
        assert_eq!(&*one.host(), "remote-x");
        assert_eq!(
            one.attachment_phase(),
            super::attachment::AttachmentPhase::Attaching
        );

        // A reload now still finds the terminal: the park reclaims the
        // attached handoff instead of leaving it for the destroy to reap.
        assert_eq!(park_prepare(&state, "remote-x", 10).len(), 1);
        assert_eq!(
            cleanup_webview(&state, "remote-x", CleanupReason::WindowDestroyed),
            0
        );
        assert!(state.sessions.read().unwrap().contains_key(&1));
    }

    #[test]
    fn parking_again_returns_the_previous_set_to_the_label_first() {
        let state = Arc::new(PtyState::default());
        let one = open(&state, 1, "remote-x");
        assert_eq!(park_prepare(&state, "remote-x", 9).len(), 1);

        // A second reload beats the page to its set: the old park comes back
        // and everything is frozen under the new handoff id.
        assert_eq!(park_prepare(&state, "remote-x", 10).len(), 1);
        let (handoff, taken) = take_parked(&state, "remote-x").expect("parked set");
        assert_eq!(handoff, 10);
        assert_eq!(taken.len(), 1);
        assert_eq!(
            one.attachment_phase(),
            super::attachment::AttachmentPhase::Detached
        );
    }

    #[test]
    fn a_window_closed_mid_handoff_still_kills_its_detached_terminals() {
        let state = Arc::new(PtyState::default());
        let moving = open(&state, 1, "space-a");
        let pid = moving.shell_pid as i32;
        drop(moving);
        handoff::handoff_prepare(&state, 7, &[1], "space-a", "main").expect("prepare");
        handoff::handoff_detach(&state, 7, &[1], "space-a").expect("detach");
        assert_eq!(
            state.sessions.read().unwrap().get(&1).unwrap().attachment_phase(),
            super::attachment::AttachmentPhase::Detached
        );

        assert_eq!(
            cleanup_webview(&state, "space-a", CleanupReason::WindowDestroyed),
            1
        );
        assert!(state.sessions.read().unwrap().get(&1).is_none());
        wait_for("the shell to be killed", || unsafe {
            let mut status = 0;
            libc::waitpid(pid, &mut status, libc::WNOHANG) == pid
                || libc::kill(pid, 0) != 0
        });
    }

    #[test]
    fn a_committed_rescue_is_forgotten() {
        let state = Arc::new(PtyState::default());
        let one = open(&state, 1, "remote-x");
        assert_eq!(rescue_prepare(&state, "remote-x", "main", 9).len(), 1);
        handoff::handoff_attach(&state, 9, &[1], "main").expect("attach");
        let (token, epoch) = {
            let attachment = one.attachment.read().unwrap();
            (attachment.token(), attachment.epoch())
        };
        handoff::handoff_commit(&state, 9, &[(1, token, epoch)]).expect("commit");
        assert!(!state.rescues.lock().unwrap().contains(&9));

        // The relay is history: closing it now would be a plain cleanup.
        assert_eq!(
            cleanup_webview(&state, "remote-x", CleanupReason::WindowDestroyed),
            0
        );
    }
}
