//! The app as a client of the local terminal host (Phase 5, Task 5.1).
//!
//! A hosted terminal is an SSH server's terminal one step closer: the same
//! `RemoteWorkspace` client, the same session pipeline (`remote::parts`), but
//! over a Unix socket to `terax-agent host` on this machine instead of an
//! ssh process. The shell belongs to the host: dropping the session detaches
//! it, and only closing the tab (or "stop all") ends it.
//!
//! The host runs from a copy outside the install (`host_install`), starts
//! detached (`host::start`), is found or started under a lock (`host::find`)
//! and is checked by capability (`host.v1`, ...), never by version.
//!
//! Everything here is behind `terminal.host`, which is off by default: with
//! it off nothing in this module is reached and the in-process engine runs
//! exactly as before (Task 5.4 keeps it forever as the fallback).

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use portable_pty::PtySize;
use serde::Serialize;
use tauri::Manager;

use terax_remote_protocol::host::start::StartSpec;
#[cfg(unix)]
use terax_remote_protocol::host::find;

use terax_remote_protocol::client::RemoteWorkspace;
use terax_remote_protocol::message::{PtyEvent as WireEvent, PtyId, PtySpec};

use super::host_install;
use super::session::{self, Host, PtyEvents};
use super::{remote, ControlState, PtyState};

/// No shells and no client for this long, and the host exits by itself.
/// The same ten minutes as the host's own default.
const IDLE_EXIT: Duration = Duration::from_secs(600);

/// What the app needs to start the host: the binary copy, its hash, and the
/// paths. Resolved once, when the app is set up.
struct Config {
    spec: StartSpec,
    version: String,
    sha256: String,
}

static CONFIG: OnceLock<Option<Config>> = OnceLock::new();
static ENABLED: AtomicBool = AtomicBool::new(false);
static CONNECTION: OnceLock<Mutex<Option<Arc<RemoteWorkspace>>>> = OnceLock::new();
/// The work that failed to start a host, said once (Task 5.4).
static SAID: AtomicBool = AtomicBool::new(false);

/// Whether a hosted shell is what `pty_open` should try first.
pub fn enabled() -> bool {
    ENABLED.load(Ordering::Relaxed)
}

/// Resolves the host copy once at start. Missing agent (a dev tree without
/// `pnpm build:agent`), missing data dir: no config, and enabling says why.
pub fn install(app: &tauri::AppHandle) {
    CONFIG.get_or_init(|| resolve(app));
}

fn resolve(app: &tauri::AppHandle) -> Option<Config> {
    let data = app.path().app_data_dir().ok()?;
    let resources = app.path().resource_dir().ok();
    let source = host_install::source(resources.as_deref(), crate::modules::remote_agent::dev_root())?;
    let version = env!("CARGO_PKG_VERSION").to_string();
    let copy = host_install::ensure(&data, &version, &source).ok()?;
    let socket = socket_for(app);
    let spec = StartSpec {
        program: copy.path.clone(),
        log: Some(socket.with_file_name("host.log")),
        socket,
        idle_exit: IDLE_EXIT,
        app: std::env::current_exe().ok(),
    };
    Some(Config { spec, version, sha256: copy.sha256 })
}

/// `$XDG_RUNTIME_DIR/terax/host-<app identifier>.sock` (or the temp-dir
/// fallback the host uses), so Terax Dev and the installed app never share a
/// host or a socket (Task 5.4's "its own identifier, data dir and socket").
fn socket_for(app: &tauri::AppHandle) -> PathBuf {
    let identifier: String = app.config().identifier.clone();
    terax_remote_protocol::host::runtime_dir().join(format!("host-{identifier}.sock"))
}

/// The host needs a Unix socket; a Windows build has no host client, so
/// every pane opens in-process and Settings shows this reason.
const UNSUPPORTED_REASON: &str = "background terminals need Linux or macOS in this build";

fn config() -> Result<&'static Config, String> {
    #[cfg(not(unix))]
    return Err(UNSUPPORTED_REASON.to_string());
    #[cfg(unix)]
    CONFIG
        .get()
        .and_then(|config| config.as_ref())
        .ok_or_else(|| {
            "the terminal host is not in this build (its agent is missing)".to_string()
        })
}

/// The one connection to the host, started if nothing is listening.
#[cfg(unix)]
fn connection() -> Result<Arc<RemoteWorkspace>, String> {
    let slot = CONNECTION.get_or_init(|| Mutex::new(None));
    let mut slot = slot.lock().unwrap();
    if let Some(ws) = slot.as_ref() {
        if !ws.is_closed() {
            return Ok(ws.clone());
        }
    }
    let config = config()?;
    let (workspace, launched) = find::connect_workspace(&config.spec, find::WAIT, vec!["/".into()])
        .map_err(|error| format!("the terminal host did not answer: {error}"))?;
    if let Some(launched) = launched {
        record(config, launched);
    }
    let workspace = Arc::new(workspace);
    *slot = Some(workspace.clone());
    Ok(workspace)
}

fn record(config: &Config, launched: terax_remote_protocol::host::start::Launched) {
    #[cfg(unix)]
    {
        let Some(app) = APP.get() else { return };
        let Ok(data) = app.path().app_data_dir() else { return };
        let (pid, unit) = match launched {
            terax_remote_protocol::host::start::Launched::Detached { pid } => (Some(pid), None),
            terax_remote_protocol::host::start::Launched::Systemd { unit } => (None, Some(unit)),
        };
        let started = host_install::started_for(&config.spec.socket, &config.sha256, pid, unit);
        if let Err(error) = host_install::record_started(&data, &config.version, &started) {
            log::warn!("host started but not recorded: {error}");
        }
    }
    #[cfg(not(unix))]
    {
        let _ = (config, launched);
    }
}

static APP: OnceLock<tauri::AppHandle> = OnceLock::new();

/// Called from `setup`: the host's record and attach path need the app.
pub fn remember(app: &tauri::AppHandle) {
    let _ = APP.set(app.clone());
    install(app);
}

/// What Settings shows (Task 5.6) and what a failed start reports once.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub enabled: bool,
    pub running: bool,
    pub version: Option<String>,
    pub instance: Option<String>,
    pub shells: usize,
    pub reason: Option<String>,
}

/// Turns hosted terminals on or off. On, it starts or finds the host now, so
/// a failure is reported at the switch instead of at the first terminal.
pub fn set_enabled(state: &PtyState, on: bool) -> Result<Status, String> {
    if !on {
        ENABLED.store(false, Ordering::SeqCst);
        if let Some(slot) = CONNECTION.get() {
            slot.lock().unwrap().take();
        }
        return Ok(status());
    }
    let workspace = connection()
        .map_err(|_| UNSUPPORTED_REASON.to_string())?;
    if let Some(instance) = instance_of() {
        state.adopt_host_instance(instance);
    }
    let _ = workspace.ping(Duration::from_secs(3));
    ENABLED.store(true, Ordering::SeqCst);
    SAID.store(false, Ordering::SeqCst);
    Ok(status())
}

/// The host's PTY instance id, from `control.json` beside its socket: saved
/// leaves match on it, so a restart of the app reattaches instead of
/// spawning (Task 5.2).
pub fn instance_of() -> Option<String> {
    let config = CONFIG.get()?.as_ref()?;
    let descriptor = config.spec.socket.with_file_name("control.json");
    let body: serde_json::Value = serde_json::from_slice(&std::fs::read(descriptor).ok()?).ok()?;
    body.get("instance")?.as_str().map(str::to_string)
}

/// Whether the host's socket answers right now, without starting it.
#[cfg(unix)]
fn listening(config: &Config) -> bool {
    std::os::unix::net::UnixStream::connect(&config.spec.socket).is_ok()
}

pub fn status() -> Status {
    let enabled = self::enabled();
    #[cfg(not(unix))]
    return Status {
        enabled,
        running: false,
        version: None,
        instance: None,
        shells: 0,
        reason: Some(UNSUPPORTED_REASON.into()),
    };
    #[cfg(unix)]
    let config = CONFIG.get().and_then(|config| config.as_ref());
    let Some(config) = config else {
        return Status {
            enabled,
            running: false,
            version: None,
            instance: None,
            shells: 0,
            reason: Some("the terminal host is not in this build (its agent is missing)".into()),
        };
    };
    let running = listening(config);
    let shells = if running {
        connection()
            .and_then(|ws| ws.host_list().map_err(|e| e.to_string()))
            .map(|list| list.iter().filter(|pty| pty.exit.is_none()).count())
            .unwrap_or(0)
    } else {
        0
    };
    Status {
        enabled,
        running,
        version: Some(config.version.clone()),
        instance: instance_of(),
        shells,
        reason: None,
    }
}

/// The environment a hosted shell gets: the host's control socket and the
/// pane token, in place of the app's TCP port. Everything else the engine
/// adds (TERM, TERAX_TERMINAL, blocks) arrives the same way.
fn control_env(env: Option<&crate::modules::control::ShellControlEnv>, config: &Config) -> Vec<(String, String)> {
    let Some(env) = env else { return Vec::new() };
    let address = config.spec.socket.with_file_name("control.sock");
    let mut pairs = vec![
        ("TERAX_CONTROL_ADDR".to_string(), address.to_string_lossy().into_owned()),
        ("TERAX_CONTROL_TOKEN".to_string(), env.token.clone()),
        ("TERAX_PANE_ID".to_string(), env.pane_id.to_string()),
    ];
    if let Some(cli) = &env.cli_path {
        pairs.push(("TERAX_CLI".to_string(), cli.clone()));
    }
    pairs
}

/// Opens a shell in the host and runs it through the app's session, exactly
/// like a local one. The host mints the id, so `PtyOpenResult.id` is the
/// host's id: the next saved leaf records the id that survives a restart.
pub(super) struct Open<'a> {
    pub state: &'a PtyState,
    pub control: &'a ControlState,
    pub app: &'a tauri::AppHandle,
    pub label: &'a str,
    pub cols: u16,
    pub rows: u16,
    pub cwd: Option<String>,
    pub blocks: bool,
    pub pane_id: Option<u32>,
    pub class: super::PresentationClass,
    pub colors: Option<super::TerminalColors>,
    pub control_env: Option<crate::modules::control::ShellControlEnv>,
    /// The resume command for a fresh shell, when this pane had an agent
    /// conversation. A shell joined by `attach` never gets one: it is the
    /// same process it always was, so nothing is typed into it.
    pub resume: Option<String>,
}

/// The app ids hosted terminals live in: `HOST_ID_BASE` and up, never taken
/// by the in-process counter, so a host id can never collide with a live
/// in-process terminal (and overwrite it). Every app id stays below the
/// stream's `RESUME_FLAG` (bit 31), which the ack wire reserves.
const HOST_ID_BASE: u32 = super::wire::RESUME_FLAG >> 1;

/// The app id a host's wire id is keyed under: the base plus the wire id.
/// A wire id at or past the base cannot be keyed this way.
pub(super) fn app_id(wire: PtyId) -> Result<u32, String> {
    u32::try_from(wire)
        .ok()
        .filter(|wire| *wire < HOST_ID_BASE)
        .map(|wire| HOST_ID_BASE + wire)
        .ok_or_else(|| format!("the host minted terminal id {wire}, too large for this app"))
}

/// The wire id an app id names, when the app id is in the hosted range.
pub(super) fn wire_id(id: u32) -> Option<PtyId> {
    (id >= HOST_ID_BASE).then(|| PtyId::from(id - HOST_ID_BASE))
}

/// The missing ids a view may join from the host: those whose shell the host
/// still lists as open. Any other id (an exited shell, or one saved under an
/// id this build does not map to the host) is simply gone.
pub(super) fn attachable(missing: &[u32], open: &[PtyId]) -> Vec<u32> {
    missing
        .iter()
        .copied()
        .filter(|id| wire_id(*id).is_some_and(|wire| open.contains(&wire)))
        .collect()
}

#[cfg(unix)]
pub(super) fn open(request: Open<'_>) -> Result<super::PtyOpenResult, String> {
    let config = config()?;
    let workspace = connection()?;
    let size = PtySize { cols: request.cols, rows: request.rows, pixel_width: 0, pixel_height: 0 };
    let env = control_env(request.control_env.as_ref(), config);
    let (id, program, rx) = workspace
        .pty_open(PtySpec {
            cwd: request.cwd,
            cols: request.cols,
            rows: request.rows,
            command: None,
            env: env.clone(),
            blocks: request.blocks,
        })
        .map_err(|error| format!("the host did not open a shell: {error}"))?;
    let wire = id;
    let id = app_id(wire)?;
    let token = request.state.next_token.fetch_add(1, Ordering::Relaxed);
    let events: Arc<dyn PtyEvents> = Arc::new(super::AppEvents(request.app.clone()));
    let owner: Arc<str> = Arc::from(request.label);
    let sink: Arc<dyn super::sink::PtySink> = Arc::new(request.state.hub.clone());
    let host = Host::new(
        id,
        token,
        events.clone(),
        owner,
        sink,
        request.class,
        request.pane_id,
        request.colors,
    );
    let resume = request.resume.map(|line| {
        let app = request.app.clone();
        let instance = request.state.instance();
        session::ResumeLine {
            line,
            written: Arc::new(move || {
                if let Some(store) = app.try_state::<crate::modules::spaces::SpacesStore>() {
                    store.set_leaf_session(id, &instance, None);
                }
            }),
        }
    });
    let session = session::run(
        host,
        size,
        resume,
        remote::parts(workspace.clone(), wire, rx, Vec::new(), size, "the terminal host", program, true),
    )?;
    // The pane's token is what the host accepts hooks for, for this pty.
    if let Some(env) = &request.control_env {
        grant(config, wire, &env.token);
    }
    let attachment = session.attachment_token().to_string();
    if let Err((error, session)) = request.state.insert_new(id, session) {
        let _ = workspace.pty_close(wire);
        drop(session);
        return Err(error);
    }
    request.state.note_facts_changed();
    if let Some(env) = &request.control_env {
        request.control.activate_shell(
            env,
            id,
            &crate::modules::agent_events::TauriAgentHost(request.app),
        );
    }
    log::info!("pty opened in the host id={id} cols={} rows={}", request.cols, request.rows);
    Ok(super::PtyOpenResult { id, token: attachment })
}

#[cfg(not(unix))]
pub(super) fn open(_request: Open<'_>) -> Result<super::PtyOpenResult, String> {
    Err(UNSUPPORTED_REASON.to_string())
}

/// Joins a shell the host already owns, from its replay log. Used at boot for
/// a saved leaf whose `ptyInstance` is the host's and whose `ptyId` is still
/// listed (Task 5.2). The caller passes the app id; the wire id is derived.
/// An id below the hosted range names no host shell and is refused here, so
/// it can never bind to (or be mistaken for) an in-process terminal.
pub(super) fn attach(state: &PtyState, label: &str, id: u32) -> Result<(), String> {
    #[cfg(not(unix))]
    {
        let _ = (state, label, id);
        return Err(UNSUPPORTED_REASON.to_string());
    }
    #[cfg(unix)]
    let wire = match wire_id(id) {
        Some(wire) => wire,
        None => {
            return Err(format!("terminal id {id} is not a hosted terminal"));
        }
    };
    if state
        .sessions
        .read()
        .unwrap()
        .get(&id)
        .is_some_and(|session| session.is_hosted())
    {
        return Ok(());
    }
    let config = config()?;
    let workspace = connection()
        .map_err(|_| UNSUPPORTED_REASON.to_string())?;
    let events = workspace
        .pty_attach_events(wire)
        .map_err(|error| format!("the host did not attach terminal {id}: {error}"))?;
    let snapshot = workspace
        .pty_attach(wire, 0)
        .map_err(|error| format!("the host did not replay terminal {id}: {error}"))?;
    let first: Vec<u8> = snapshot
        .events
        .iter()
        .filter_map(|event| match event {
            WireEvent::Output { bytes } => Some(bytes.clone()),
            _ => None,
        })
        .collect::<Vec<Vec<u8>>>()
        .concat();
    let _ = workspace.pty_credit(wire, first.len() as u64);
    let size = PtySize { cols: snapshot.cols, rows: snapshot.rows, pixel_width: 0, pixel_height: 0 };
    let token = state.next_token.fetch_add(1, Ordering::Relaxed);
    let app = APP.get().ok_or_else(|| "the app is not set up yet".to_string())?;
    let host_events: Arc<dyn PtyEvents> = Arc::new(super::AppEvents(app.clone()));
    let owner: Arc<str> = Arc::from(label);
    let sink: Arc<dyn super::sink::PtySink> = Arc::new(state.hub.clone());
    let host = Host::new(id, token, host_events, owner, sink, Default::default(), None, None);
    let session = remote::attach_host(host, size, workspace, wire, events, first)?;
    if let Err((error, session)) = state.insert_new(id, session) {
        // Another view of this shell won the id: let go of ours without
        // ending the shell the occupant is showing.
        session.detach();
        drop(session);
        return Err(error);
    }
    state.note_facts_changed();
    let _ = config;
    log::info!("pty attached in the host id={id}");
    Ok(())
}

/// Tells the host which pty a pane token belongs to, over its control socket.
#[cfg(unix)]
fn grant(config: &Config, id: PtyId, token: &str) {
    let descriptor = config.spec.socket.with_file_name("control.json");
    let Ok(bytes) = std::fs::read(&descriptor) else { return };
    let Ok(body) = serde_json::from_slice::<serde_json::Value>(&bytes) else { return };
    let Some(host_token) = body.get("token").and_then(|value| value.as_str()) else { return };
    let address = config.spec.socket.with_file_name("control.sock");
    use std::io::Write;
    let Ok(mut stream) = std::os::unix::net::UnixStream::connect(&address) else { return };
    let request = serde_json::json!({
        "protocol": 1,
        "id": "grant",
        "token": host_token,
        "method": "grant",
        "params": { "pty": id, "token": token },
    });
    let _ = stream.write_all(format!("{request}\n").as_bytes());
    let _ = stream.flush();
}

/// Every shell the host holds, for the "Detached terminals" list and the
/// stop-all action.
pub fn list() -> Vec<terax_remote_protocol::message::PtyInfo> {
    #[cfg(not(unix))]
    return Vec::new();
    #[cfg(unix)]
    connection()
        .and_then(|ws| ws.host_list().map_err(|error| error.to_string()))
        .unwrap_or_default()
}

/// Asks the host to end every shell it holds.
pub fn stop_all() -> Result<usize, String> {
    #[cfg(not(unix))]
    {
        return Ok(0);
    }
    #[cfg(unix)]
    let workspace = connection()?;
    let shells = workspace.host_list().map_err(|error| error.to_string())?;
    let mut closed = 0;
    for shell in shells.iter().filter(|shell| shell.exit.is_none()) {
        if workspace.pty_close(shell.id).is_ok() {
            closed += 1;
        }
    }
    Ok(closed)
}

/// True the first time in this run: the fallback is said once, not per pane.
fn first_failure() -> bool {
    !SAID.swap(true, Ordering::SeqCst)
}

/// Says why the host was not used, once per run, and tells the user where to
/// look. The terminal still opens in-process (Task 5.4).
pub(super) fn note_once(reason: &str) {
    if !first_failure() {
        return;
    }
    log::warn!("terminal host unavailable, using in-process terminals: {reason}");
    if let Some(app) = APP.get() {
        use tauri::Emitter;
        let _ = app.emit("terax://host-fallback", reason.to_string());
    }
}

/// A shell the host holds that no window of this app is showing: the
/// "Detached terminals" list (Task 5.2). Nothing here kills them.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Detached {
    pub id: u64,
    pub cwd: Option<String>,
    pub title: Option<String>,
    pub agent: Option<String>,
    pub started_ms: u64,
}

#[tauri::command]
pub fn host_status() -> Status {
    status()
}

#[tauri::command]
pub fn host_set_enabled(state: tauri::State<'_, PtyState>, enabled: bool) -> Result<Status, String> {
    set_enabled(&state, enabled)
}

#[tauri::command]
pub fn host_stop_all() -> Result<usize, String> {
    stop_all()
}

#[tauri::command]
pub fn host_detached(state: tauri::State<'_, PtyState>) -> Vec<Detached> {
    let viewed: Vec<PtyId> = state
        .sessions
        .read()
        .unwrap()
        .keys()
        .filter_map(|id| wire_id(*id))
        .collect();
    list()
        .into_iter()
        .filter(|shell| shell.exit.is_none() && !viewed.contains(&shell.id))
        .map(|shell| Detached {
            id: shell.id,
            cwd: shell.cwd,
            title: shell.title,
            agent: shell.agent,
            started_ms: shell.started_ms,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_fallback_is_reported_once_per_run() {
        SAID.store(false, Ordering::SeqCst);
        assert!(first_failure(), "the first failure is reported");
        assert!(!first_failure(), "the second is not");
    }

    #[test]
    fn app_and_wire_ids_round_trip_in_their_own_range() {
        // Hosted ids live at 1 << 30 and up; in-process ids stay below it.
        assert_eq!(app_id(1).unwrap(), HOST_ID_BASE + 1);
        assert_eq!(wire_id(app_id(1).unwrap()), Some(PtyId::from(1u32)));
        assert_eq!(wire_id(1), None, "an in-process id names no host shell");
        assert!(app_id(PtyId::from(HOST_ID_BASE)).is_err());
        // The largest hosted id still fits the ack wire, whose bit 31 is
        // the resume flag: an id at or above it is refused by the frontend.
        let largest = app_id(PtyId::from(HOST_ID_BASE - 1)).unwrap();
        assert!(largest < super::super::wire::RESUME_FLAG, "{largest}");
    }

    #[test]
    fn a_view_joins_only_the_shells_the_host_still_holds() {
        let held = app_id(3).unwrap();
        let gone = app_id(4).unwrap();
        // Saved by the build that keyed hosted ids at 1 << 31: it maps to a
        // wire id the host never minted.
        let stale = (1u32 << 31) + 3;
        assert_eq!(attachable(&[held, gone, stale, 7], &[PtyId::from(3u32)]), vec![held]);
    }

    /// Task 5.4: a host that cannot be started must not take the terminals
    /// with it. The switch refuses, `enabled()` stays false, and every pane
    /// therefore opens in-process -- the permanent fallback.
    #[cfg(unix)]
    #[test]
    fn a_host_that_cannot_start_keeps_terminals_in_process() {
        let dir = tempfile::tempdir().unwrap();
        let spec = StartSpec {
            program: dir.path().join("no-such-agent"),
            log: None,
            socket: dir.path().join("host.sock"),
            idle_exit: Duration::from_secs(30),
            app: None,
        };
        let _ = CONFIG.set(Some(Config {
            spec,
            version: "test".into(),
            sha256: "0".repeat(64),
        }));

        let state = PtyState::default();
        let refused = set_enabled(&state, true);
        assert!(
            refused.is_err(),
            "the switch refuses a host that cannot start"
        );
        assert!(
            !enabled(),
            "a failed start leaves pty_open on the in-process path"
        );
        assert!(!status().running);
    }
}
