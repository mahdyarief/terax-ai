//! The non-Unix twin of `hosted`: the same surface the rest of the app
//! calls, with no host behind it. The terminal host needs a Unix socket,
//! so on this build background terminals are off, every pane opens
//! in-process, and Settings shows the reason. The id arithmetic is the
//! shared one, so a saved hosted id still maps the same way.

use serde::Serialize;

use terax_remote_protocol::message::{PtyId, PtyInfo};

use super::hosted_ids;
use super::{ControlState, PtyState};

/// Why there is no host in this build: Settings shows it verbatim.
const UNSUPPORTED_REASON: &str = "background terminals need Linux or macOS in this build";

/// Whether a hosted shell is what `pty_open` should try first. Never here.
pub fn enabled() -> bool {
    false
}

/// No host to resolve: nothing to install, and enabling refuses anyway.
pub fn install(_app: &tauri::AppHandle) {}

/// Called from `setup`: no app handle is kept, because there is no host
/// record or attach path to serve.
pub fn remember(_app: &tauri::AppHandle) {}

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

/// There is no host instance in this build, so a saved leaf never matches
/// one and opens fresh instead.
pub fn instance_of() -> Option<String> {
    None
}

/// Turns hosted terminals on or off. On refuses with the reason, so the
/// switch stays off and `pty_open` keeps the in-process path.
pub fn set_enabled(_state: &PtyState, on: bool) -> Result<Status, String> {
    if on {
        return Err(UNSUPPORTED_REASON.to_string());
    }
    Ok(status())
}

pub fn status() -> Status {
    Status {
        enabled: false,
        running: false,
        version: None,
        instance: None,
        shells: 0,
        reason: Some(UNSUPPORTED_REASON.into()),
    }
}

/// Opens a shell in the host. There is none here; the caller falls back
/// to the in-process engine and says the reason once.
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
    pub resume: Option<String>,
}

pub(super) fn open(_request: Open<'_>) -> Result<super::PtyOpenResult, String> {
    Err(UNSUPPORTED_REASON.to_string())
}

/// The app id a host's wire id is keyed under (the shared arithmetic).
pub(super) use hosted_ids::app_id;

/// The wire id an app id names, when the app id is in the hosted range.
pub(super) use hosted_ids::wire_id;

/// The missing ids a view may join from the host: none, because no shell
/// is hosted here -- the shared filter over an empty open list.
pub(super) use hosted_ids::attachable;

/// Joins a shell the host already owns. There is no host here, so every
/// id is refused the same way.
pub(super) fn attach(_state: &PtyState, _label: &str, _id: u32) -> Result<(), String> {
    Err(UNSUPPORTED_REASON.to_string())
}

/// Every shell the host holds: none in this build.
pub fn list() -> Vec<PtyInfo> {
    Vec::new()
}

/// Asks the host to end every shell it holds: none, so none ended.
pub fn stop_all() -> Result<usize, String> {
    Ok(0)
}

/// Says why the host was not used, once per run. Swallowed here: the
/// no-op `attach` above never reaches a caller that could say it, and
/// `pty_open` only calls this after a real `open` failure.
pub(super) fn note_once(_reason: &str) {}

/// A shell the host holds that no window of this app is showing: none in
/// this build.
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
    fn the_twin_reports_off_with_the_reason() {
        assert!(!enabled());
        let status = status();
        assert!(!status.enabled && !status.running);
        assert_eq!(status.shells, 0);
        assert_eq!(status.reason.as_deref(), Some(UNSUPPORTED_REASON));
        assert!(instance_of().is_none());
    }

    #[test]
    fn turning_it_on_refuses_and_stays_off() {
        let state = PtyState::default();
        assert!(set_enabled(&state, true).is_err());
        assert!(set_enabled(&state, false).is_ok());
        assert!(!enabled());
    }

    #[test]
    fn nothing_is_held_or_joined() {
        assert!(list().is_empty());
        assert_eq!(stop_all(), Ok(0));
        let state = PtyState::default();
        assert!(attach(&state, "main", app_id(1).unwrap()).is_err());
        assert_eq!(attachable(&[app_id(1).unwrap()], &[]), Vec::<u32>::new());
    }
}
