// The engine lives in `terax-pty-core`; the names it had here still resolve.
pub(crate) use terax_pty_core::{
    agent_detect, attachment, facts, foreground, output, presentation, queue, replay, session,
    shell_init, sink, terminal_colors, wake,
};

mod gate;
pub mod host_install;
#[cfg(unix)]
pub(crate) mod hosted;
#[cfg(not(unix))]
#[path = "hosted_unsupported.rs"]
pub(crate) mod hosted;
pub(crate) mod hosted_ids;
mod view;
pub(crate) mod hub;
pub mod paste_image;
pub(crate) mod protocol;
pub(crate) mod remote;
#[cfg(test)]
mod session_tests;
mod wire;

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock, RwLock};

use base64::Engine;
use serde::Serialize;
use std::thread;

use portable_pty::PtySize;
use tauri::{Emitter, Manager};

use crate::modules::control::ControlState;
use crate::modules::workspace::{user_spawn_cwd_or_home, WorkspaceEnv, WorkspaceRegistry};
use attachment::{AttachToken, LeaseEpoch};
use hub::{Command, Hub};
pub use presentation::PresentationClass;
pub use protocol::stream_protocol;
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

fn to_replay_payload(replay: view::Replay) -> PtyReplayPayload {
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
    /// Unique per PTY set: ids restart at 1 on every launch, so a saved
    /// layout may only reclaim a shell when its recorded instance matches.
    /// With `terminal.host` on it is the host's instance, which outlives the
    /// app; otherwise it is this process's.
    instance_id: std::sync::RwLock<String>,
    /// Bumped when a shell's title, cwd or agent state changes, so the
    /// monitor's tab list can follow without a window publishing it.
    facts: tokio::sync::watch::Sender<u64>,
    _facts_keepalive: tokio::sync::watch::Receiver<u64>,
    hub: Hub,
    /// Resolved from the app's config on the first `terax-pty` request.
    origins: OnceLock<gate::AllowedOrigins>,
}

impl Default for PtyState {
    fn default() -> Self {
        let (facts, facts_keepalive) = tokio::sync::watch::channel(0u64);
        Self {
            sessions: RwLock::new(HashMap::new()),
            next_id: AtomicU32::new(1),
            next_token: AtomicU64::new(1),
            instance_id: std::sync::RwLock::new(random_instance_id().to_string()),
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
    /// The PTY id space layouts record (`ptyInstance`): this run's, or the
    /// host's once hosted terminals are on.
    pub(crate) fn instance(&self) -> String {
        self.instance_id.read().unwrap().clone()
    }

    /// Adopts the host's instance id, so leaves saved under it view their
    /// shells after a restart instead of spawning new ones (Task 5.2). The
    /// host mints a new id when it restarts, so this is called each time the
    /// app connects to it.
    pub(crate) fn adopt_host_instance(&self, instance: String) {
        *self.instance_id.write().unwrap() = instance;
    }

    /// Puts a live session in the registry, refusing an id another session
    /// already holds: a silent overwrite would drop the live session and its
    /// waiter's reap would then remove the newcomer from under its pane.
    /// On refusal the session comes back, so the caller can end it: it is
    /// already running and tracked by nothing.
    pub(super) fn insert_new(
        &self,
        id: u32,
        session: Arc<Session>,
    ) -> Result<(), (String, Arc<Session>)> {
        let mut sessions = self.sessions.write().unwrap();
        if sessions.contains_key(&id) {
            log::warn!("pty id {id} is already in use; keeping the live session");
            return Err((format!("terminal id {id} is already in use"), session));
        }
        sessions.insert(id, session);
        Ok(())
    }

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

    /// What `take` does when a session is reaped: only the session that
    /// itself finished leaves the registry. A refused newcomer under a
    /// colliding id is tracked by nothing, so its reap names the id while
    /// the live occupant has not finished -- taking it would remove the
    /// occupant `insert_new` meant to keep.
    pub(super) fn take_finished(&self, id: u32) -> Option<Arc<Session>> {
        let mut sessions = self.sessions.write().unwrap();
        let finished = sessions
            .get(&id)
            .is_some_and(|session| session.finished.load(Ordering::Acquire));
        if !finished {
            return None;
        }
        let session = sessions.remove(&id);
        drop(sessions);
        if session.is_some() {
            self.hub.submit(Command::Unregister { id });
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

/// What a window's going away does to its terminals. A window only views
/// them: a reload or a destroy drops its stream and its views, and the shells
/// keep running for the next view (the store's view of its spaces goes back
/// to main). Only quitting Terax ends them.
pub fn cleanup_webview(state: &PtyState, label: &str, reason: CleanupReason) -> usize {
    let held: Vec<u32> = state
        .sessions
        .read()
        .unwrap()
        .iter()
        .filter(|(_, session)| &*session.host() == label)
        .map(|(id, _)| *id)
        .collect();
    match reason {
        CleanupReason::Navigation => {
            state.hub.submit(Command::ResetWebview {
                label: Arc::from(label),
            });
            0
        }
        CleanupReason::WindowDestroyed => {
            // The hub keeps serving them until the next view rebinds them; a
            // forgotten entry would leave a shell that runs and shows nothing.
            state.hub.submit(Command::RemoveWebview {
                label: Arc::from(label),
                keep: held,
            });
            0
        }
        CleanupReason::AppShutdown => {
            state.hub.submit(Command::RemoveWebview {
                label: Arc::from(label),
                keep: Vec::new(),
            });
            // Closing main destroys its window before `RunEvent::Exit` runs,
            // so this is the quit path too: a hosted shell is let go here.
            detach_shells_of(state, label)
        }
    }
}

/// Lets go of every shell without ending it (Terax is quitting, and the
/// shells belong to the terminal host). Closing the tab still ends a shell;
/// quitting detaches.
pub fn detach_every_shell(state: &PtyState) -> usize {
    detach_shells_where(state, |_| true)
}

/// The quit path of one window: every shell it holds is let go. `main`'s
/// window is destroyed (and its shells reaped) before `RunEvent::Exit`, so
/// this runs on both quit paths and must match `detach_every_shell`.
fn detach_shells_of(state: &PtyState, label: &str) -> usize {
    detach_shells_where(state, |host| host == label)
}

fn detach_shells_where(state: &PtyState, matches: impl Fn(&str) -> bool) -> usize {
    let owned = take_shells_where(state, matches);
    let count = owned.len();
    for (id, session) in owned {
        state.hub.submit(Command::Unregister { id });
        // A host's shell outlives this app, so dropping its view detaches.
        // An in-process or server terminal is still ours to end: a host that
        // failed to start leaves those, and quitting must not orphan them.
        if session.is_hosted() {
            session.detach();
        }
        reap(id, session, "app exit (detached)");
    }
    count
}

/// Ends every shell, whichever window holds it (Terax is quitting).
pub fn close_every_shell(state: &PtyState) -> usize {
    let drained: Vec<(u32, Arc<Session>)> = state.sessions.write().unwrap().drain().collect();
    let count = drained.len();
    for (id, session) in drained {
        state.hub.submit(Command::Unregister { id });
        reap(id, session, "app exit");
    }
    count
}

/// Ends every shell whose window label matches: a revoked device on a
/// headless host, where nobody at the machine could close them.
pub(crate) fn close_shells_where(state: &PtyState, matches: impl Fn(&str) -> bool) -> usize {
    let owned = take_shells_where(state, matches);
    let count = owned.len();
    for (id, session) in owned {
        state.hub.submit(Command::Unregister { id });
        reap(id, session, "close shells of a label");
    }
    count
}

/// Removes every session whose window label matches, for its caller to reap.
fn take_shells_where(
    state: &PtyState,
    matches: impl Fn(&str) -> bool,
) -> Vec<(u32, Arc<Session>)> {
    let mut sessions = state.sessions.write().unwrap();
    let ids: Vec<u32> = sessions
        .iter()
        .filter(|(_, session)| matches(&session.host()))
        .map(|(id, _)| *id)
        .collect();
    ids.into_iter()
        .filter_map(|id| sessions.remove(&id).map(|session| (id, session)))
        .collect()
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
    if let Err(e) = session.end() {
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

/// The app's side of a terminal: the engine's reports become window events,
/// and a session that ended is handed back to `PtyState`.
pub(super) struct AppEvents(pub(super) tauri::AppHandle);

impl session::PtyEvents for AppEvents {
    fn signal(&self, signal: agent_detect::AgentSignal) {
        let _ = self.0.emit(session::AGENT_EVENT, signal);
    }

    fn notify(&self, event: agent_detect::TerminalNotificationEvent) {
        let _ = self.0.emit(session::NOTIFICATION_EVENT, event);
    }

    fn facts_changed(&self) {
        if let Some(state) = self.0.try_state::<PtyState>() {
            state.note_facts_changed();
        }
    }

    fn reaped(&self, id: u32) {
        if let Some(state) = self.0.try_state::<PtyState>() {
            if let Some(session) = state.take_finished(id) {
                session::drop_session(session);
            }
        }
    }

    fn agent_exited(&self, id: u32) {
        use crate::modules::agent_events::AgentHost;
        crate::modules::agent_events::TauriAgentHost(&self.0).forget_session(id);
    }
}

/// The agent conversation a restored pane resumes: its agent, and the session
/// id that agent's CLI reopens.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResumeRequest {
    agent: String,
    session_id: String,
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
    resume: Option<ResumeRequest>,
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
    // With `terminal.host` on, a local terminal is the host's: it survives
    // this app. A host that cannot be reached says so once and falls back to
    // the in-process engine below -- the user never loses a terminal.
    if hosted::enabled() && matches!(workspace, WorkspaceEnv::Local) {
        let label = webview.label().to_string();
        let app_for_host = app.clone();
        let hosted_workspace = workspace.clone();
        let hosted_cwd = cwd.clone();
        let hosted_control = control_env.clone();
        // The hosted path builds the resume line itself, once the host has
        // minted the id the leaf is recorded under.
        let hosted_resume = resume.as_ref().and_then(|request| {
            let agent = terax_control_protocol::hook::AgentName::parse(&request.agent)?;
            crate::modules::agent_resume::resume_line(agent, &request.session_id)
        });
        let opened = tauri::async_runtime::spawn_blocking(move || {
            let state = app_for_host.state::<PtyState>();
            let control = app_for_host.state::<ControlState>();
            let registry = app_for_host.state::<WorkspaceRegistry>();
            let cwd = user_spawn_cwd_or_home(&registry, hosted_cwd.as_deref(), &hosted_workspace);
            hosted::open(hosted::Open {
                state: &state,
                control: &control,
                app: &app_for_host,
                label: &label,
                cols,
                rows,
                cwd,
                blocks,
                pane_id,
                class: presentation.unwrap_or_default(),
                colors,
                control_env: hosted_control,
                resume: hosted_resume,
            })
        })
        .await;
        match opened {
            Ok(Ok(result)) => return Ok(result),
            Ok(Err(reason)) => hosted::note_once(&reason),
            Err(error) => hosted::note_once(&format!("the host task failed: {error}")),
        }
    }
    let id = state.next_id.fetch_add(1, Ordering::Relaxed);
    // A restored pane types its resume line after the shell's first prompt,
    // and the store forgets the session once that line is in.
    let resume = resume.and_then(|resume| {
        let agent = terax_control_protocol::hook::AgentName::parse(&resume.agent)?;
        let line = crate::modules::agent_resume::resume_line(agent, &resume.session_id)?;
        let instance = state.instance();
        let clear_app = app.clone();
        Some(session::ResumeLine {
            line,
            written: std::sync::Arc::new(move || {
                if let Some(store) = clear_app.try_state::<crate::modules::spaces::SpacesStore>() {
                    store.set_leaf_session(id, &instance, None);
                }
            }),
        })
    });
    let token = state.next_token.fetch_add(1, Ordering::Relaxed);
    let credential = control_env.clone();
    let pending_credential = credential.as_ref().map(|env| control.pending_shell(env));
    let control_app = app.clone();
    let events: Arc<dyn session::PtyEvents> = Arc::new(AppEvents(app.clone()));
    let owner: Arc<str> = Arc::from(webview.label());
    let sink: Arc<dyn sink::PtySink> = Arc::new(state.hub.clone());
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
        if let WorkspaceEnv::Ssh { host: server } = &workspace {
            let size = PtySize {
                cols,
                rows,
                pixel_width: 0,
                pixel_height: 0,
            };
            let host = session::Host::new(id, token, events, owner, sink, class, pane_id, colors);
            return remote::spawn(host, size, server, cwd, blocks);
        }
        session::spawn(
            id,
            token,
            events,
            owner,
            sink,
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
            resume,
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
    if let Err((error, session)) = state.insert_new(id, session) {
        log::warn!("pty_open: {error}");
        let _ = session.end();
        session::drop_session(session);
        return Err(error);
    }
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
    session
        .resize(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| {
            log::warn!("pty_resize id={id} failed: {e}");
            e
        })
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
) -> Result<(), String> {
    close_session(&state, id, Some(webview.label()))
}

/// A view outside any window (the monitor) closed a tab. The shells go with
/// the tab whoever shows them, so the same close path runs here.
pub(crate) fn close_from_view(state: &PtyState, id: u32) -> Result<(), String> {
    close_session(state, id, None)
}

fn close_session(
    state: &PtyState,
    id: u32,
    label: Option<&str>,
) -> Result<(), String> {
    let allowed = state
        .sessions
        .read()
        .unwrap()
        .get(&id)
        .map(|session| session.attachment.read().unwrap().closable_by(label));
    if allowed == Some(false) {
        log::warn!("pty_close refused id={id} by={label:?}: another view holds it");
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
    let (events, stream_offset) = session.snapshot_history().map_err(|error| {
        log::warn!("pty_resync id={id} failed: {error:?}");
        "terminal history is unavailable; reopen this terminal".to_string()
    })?;
    let (cols, rows) = session.size();
    log::info!("pty_resync id={id} offset={stream_offset}");
    Ok(to_replay_payload(view::Replay {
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
    // A saved leaf whose shell the host still holds is joined here, from its
    // replay log (Task 5.2). Nothing is spawned for it and nothing is resumed.
    // Only a missing id in the hosted range can be such a leaf: a missing id
    // below the base is simply gone (its shell ended, or it was saved before
    // hosted ids lived at 1 << 30 and up and was never released), and the
    // "no terminal" error below lets the pane start a new shell. The ids are
    // bound exactly as given; the frontend keeps the id it saved.
    //
    // (The hosted joins above stay inert on a build with no host: `enabled()`
    // is false there, so `missing` stays empty and nothing is joined.)
    if hosted::enabled() {
        let missing: Vec<u32> = {
            let sessions = state.sessions.read().unwrap();
            ids.iter()
                .copied()
                .filter(|id| !sessions.contains_key(id) && hosted::wire_id(*id).is_some())
                .collect()
        };
        if !missing.is_empty() {
            // A saved id the host no longer holds is gone, like an exited
            // shell: it falls through to "no terminal" below and the pane
            // starts a fresh one, instead of failing the view for good.
            let open: Vec<_> = hosted::list()
                .into_iter()
                .filter(|shell| shell.exit.is_none())
                .map(|shell| shell.id)
                .collect();
            for id in hosted::attachable(&missing, &open) {
                hosted::attach(state, label.as_ref(), id)?;
            }
        }
    }
    // All or nothing: every terminal must exist before any is rebound.
    {
        let sessions = state.sessions.read().unwrap();
        if let Some(id) = ids.iter().find(|id| !sessions.contains_key(id)) {
            return Err(format!("no terminal {id}"));
        }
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
    let replays = view::view_in(state, ids, &label)?;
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
    state.instance()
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

    pub(super) fn open_in_pane_for_test(
        state: &Arc<PtyState>,
        id: u32,
        owner: &str,
        pane_id: Option<u32>,
    ) -> Arc<Session> {
        open_in_pane(state, id, owner, pane_id)
    }

    /// What the app's own events would do, without a Tauri handle.
    struct StateEvents(Arc<PtyState>);

    impl session::PtyEvents for StateEvents {
        fn signal(&self, _: agent_detect::AgentSignal) {}

        fn notify(&self, _: agent_detect::TerminalNotificationEvent) {}

        fn facts_changed(&self) {
            self.0.note_facts_changed();
        }

        fn reaped(&self, id: u32) {
            if let Some(session) = self.0.take_finished(id) {
                session::drop_session(session);
            }
        }
    }

    fn open_in_pane(
        state: &Arc<PtyState>,
        id: u32,
        owner: &str,
        pane_id: Option<u32>,
    ) -> Arc<Session> {
        let session = spawn_with(
            Host {
                id,
                token: id as u64,
                owner: Arc::from(owner),
                sink: Arc::new(state.hub.clone()),
                class: PresentationClass::Hidden,
                events: Arc::new(StateEvents(state.clone())),
                pane_id,
                link: agent_detect::AgentLink::new(),
                facts: std::sync::Arc::new(super::facts::TerminalFacts::default()),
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

    #[test]
    fn insert_new_refuses_an_occupied_id_and_keeps_the_live_session() {
        let state = Arc::new(PtyState::default());
        let first = open(&state, 1, "main");
        // A second session under the first's id, refused by `insert_new`.
        // Its host id is 1 as well, so when its shell ends its waiter reaps
        // id 1 -- the id the occupant still owns.
        let second = spawn_with(
            Host {
                id: 1,
                token: 3,
                owner: Arc::from("main"),
                sink: Arc::new(state.hub.clone()),
                class: PresentationClass::Hidden,
                events: Arc::new(StateEvents(state.clone())),
                pane_id: None,
                link: agent_detect::AgentLink::new(),
                facts: std::sync::Arc::new(super::facts::TerminalFacts::default()),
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
        assert!(state.insert_new(1, second.clone()).is_err());
        assert!(
            Arc::ptr_eq(&state.sessions.read().unwrap()[&1], &first),
            "the live session is still the one under that id"
        );
        // Ending the refused newcomer's shell makes its waiter reap id 1.
        // That reap must not take the occupant `insert_new` kept: the
        // occupant has not finished, so `take_finished` leaves it alone.
        // `close_output` releases the waiter's exit-drain wait, the way
        // dropping the session in `pty_open` would.
        second.end().unwrap();
        second.close_output();
        wait_for("the newcomer's reap", || second.finished.load(Ordering::Acquire));
        std::thread::sleep(Duration::from_millis(200));
        assert!(
            Arc::ptr_eq(&state.sessions.read().unwrap()[&1], &first),
            "the live session is still registered after the newcomer's reap"
        );
        first.end().unwrap();
        session::drop_session(second);
        session::drop_session(first);
    }

    fn wait_for(what: &str, condition: impl Fn() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while !condition() {
            assert!(Instant::now() < deadline, "timed out waiting for {what}");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// Task 5.2: with hosted terminals on, layouts record the host's id space,
    /// so a leaf saved before the app restarted still names its shell.
    #[test]
    fn the_app_takes_the_hosts_instance_so_saved_leaves_match_it() {
        let state = PtyState::default();
        let own = state.instance();
        state.adopt_host_instance("host-run-7".into());
        assert_eq!(state.instance(), "host-run-7");
        assert_ne!(own, "host-run-7", "a run of this process was not the host's");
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
    fn closing_an_attached_terminal_is_unconditional() {
        let state = Arc::new(PtyState::default());
        let _session = open(&state, 1, "main");
        close_session(&state, 1, None).expect("close");
        assert!(!state.sessions.read().unwrap().contains_key(&1));
        // Unknown ids stay a no-op.
        close_session(&state, 99, None).expect("unknown id");
    }

    #[test]
    fn presentation_batches_are_bounded_at_the_boundary() {
        assert!(check_presentation_batch(&[]).is_ok());
        assert!(check_presentation_batch(&vec![1; MAX_PRESENTATION_BATCH]).is_ok());
        assert!(check_presentation_batch(&vec![1; MAX_PRESENTATION_BATCH + 1]).is_err());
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
    fn destroying_a_webview_only_drops_its_views() {
        let state = Arc::new(PtyState::default());
        let shown = open(&state, 1, "space-a");
        let elsewhere = open(&state, 2, "main");
        assert_eq!(
            cleanup_webview(&state, "space-a", CleanupReason::WindowDestroyed),
            0,
            "nothing is closed"
        );
        assert!(state.sessions.read().unwrap().contains_key(&1));
        assert!(!shown.queue_closed(), "its output keeps flowing for the next view");
        // A reload (navigation) leaves the shells as they are, too.
        state.reset_webview("main");
        assert!(!elsewhere.queue_closed());
        // Quitting still ends everything.
        let _ = cleanup_webview(&state, "space-a", CleanupReason::AppShutdown);
        let _ = cleanup_webview(&state, "main", CleanupReason::AppShutdown);
        wait_for("shutdown to reap both", || state.sessions.read().unwrap().is_empty());
    }

    #[test]
    fn a_revoked_device_s_shells_are_closed_explicitly() {
        let state = Arc::new(PtyState::default());
        let _relay = open(&state, 1, "remote-dev-a");
        let _other = open(&state, 2, "main");
        // What a headless revoke does (`web_remote/app/sessions.rs`).
        assert_eq!(
            close_shells_where(&state, |host| host == "remote-dev-a"),
            1
        );
        wait_for("the relay's shell to go", || {
            !state.sessions.read().unwrap().contains_key(&1)
        });
        assert!(state.sessions.read().unwrap().contains_key(&2));
        let _ = cleanup_webview(&state, "main", CleanupReason::AppShutdown);
    }

    #[test]
    fn closing_by_match_ends_every_tab_of_one_device_only() {
        let state = Arc::new(PtyState::default());
        let _a = open(&state, 1, "remote-aa-00000001");
        let _b = open(&state, 2, "remote-aa-00000002");
        let _other = open(&state, 3, "remote-aab-00000001");
        let is_aa = |h: &str| h == "remote-aa" || h.starts_with("remote-aa-");
        assert_eq!(close_shells_where(&state, is_aa), 2);
        wait_for("both tabs' shells to go", || {
            let sessions = state.sessions.read().unwrap();
            !sessions.contains_key(&1) && !sessions.contains_key(&2)
        });
        assert!(state.sessions.read().unwrap().contains_key(&3));
        let _ = cleanup_webview(&state, "remote-aab-00000001", CleanupReason::AppShutdown);
    }

}
