//! Local PTY startup for orchestration worker tabs.
//!
//! The host has already validated the workspace root, profile, approval and
//! reserved tab ids. This module only starts the agent process directly (no
//! shell, no key injection, no hosted fallback, no automatic resume).

use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::Arc;

use portable_pty::{CommandBuilder, PtySize};
use tauri::{AppHandle, Manager};

use super::presentation::PresentationClass;
use super::session;
use super::PtyState;
use crate::modules::agent_adapters::{interactive_argv, TrustedProfile};
use crate::modules::agent_events::TauriAgentHost;
use crate::modules::control::{ControlState, ShellControlEnv};

const WORKER_COLS: u16 = 120;
const WORKER_ROWS: u16 = 30;

/// Inherited credentials or control settings must never point at another
/// pane's shell; the worker only gets its own launch environment.
const INHERITED_CONTROL_VARS: [&str; 5] = [
    "TERAX_CONTROL_ADDR",
    "TERAX_CONTROL_TOKEN",
    "TERAX_PANE_ID",
    "TERAX_CLI",
    "TERAX_TERMINAL",
];

fn command_for(
    profile: &TrustedProfile,
    model: Option<&str>,
    brief: &str,
    root: &Path,
    control: Option<&ShellControlEnv>,
) -> Result<CommandBuilder, String> {
    if !root.is_absolute() || !root.is_dir() {
        return Err("workspace root is not an absolute directory".into());
    }
    let argv = interactive_argv(profile, model, brief).map_err(|error| error.to_string())?;
    let mut command = CommandBuilder::new(&argv[0]);
    for arg in &argv[1..] {
        command.arg(arg);
    }
    command.cwd(root);
    command.env("TERM", "xterm-256color");
    for key in INHERITED_CONTROL_VARS {
        command.env_remove(key);
    }
    if let Some(control) = control {
        command.env("TERAX_CONTROL_ADDR", &control.address);
        command.env("TERAX_CONTROL_TOKEN", &control.token);
        command.env("TERAX_PANE_ID", control.pane_id.to_string());
        if let Some(cli) = &control.cli_path {
            command.env("TERAX_CLI", cli);
        }
        if let Some(bin_dir) = &control.cli_bin_dir {
            let base = std::env::var_os("PATH");
            let paths = std::iter::once(bin_dir.clone())
                .chain(base.as_deref().into_iter().flat_map(std::env::split_paths));
            if let Ok(path) = std::env::join_paths(paths) {
                command.env("PATH", path);
            }
        }
    }
    Ok(command)
}

/// Runs on a blocking thread. The tab stays unpublished until the caller
/// commits the staged model; a failed spawn leaves no session registered.
pub(crate) fn spawn_worker(
    app: &AppHandle,
    tab_id: u32,
    pane_id: u32,
    root: &Path,
    profile: &TrustedProfile,
    model: Option<&str>,
    brief: &str,
) -> Result<u32, String> {
    let (control_env, pending) = match app.try_state::<ControlState>() {
        Some(control) => match control.shell_env(pane_id) {
            Some(env) => {
                let pending = control.pending_shell(&env);
                (Some(env), Some(pending))
            }
            None => (None, None),
        },
        None => (None, None),
    };
    let command = command_for(profile, model, brief, root, control_env.as_ref())?;

    let state = app
        .try_state::<PtyState>()
        .ok_or("PTY state is unavailable")?;
    let id = state.next_id.fetch_add(1, Ordering::Relaxed);
    let owner: Arc<str> = Arc::from("main");
    let live_app = app.clone();
    let live_owner = owner.clone();
    state.begin_open(id, owner.clone(), || {
        live_app.get_webview_window(live_owner.as_ref()).is_some()
    })?;

    let spawned = (|| {
        let host = session::app_host(
            id,
            app.clone(),
            owner,
            state.hub.clone(),
            PresentationClass::Hidden,
            WORKER_COLS,
            WORKER_ROWS,
            false,
            None,
            Some(pane_id),
            Some(tab_id),
            cfg!(feature = "native-vt"),
        )?;
        session::spawn_with(
            host,
            PtySize {
                rows: WORKER_ROWS,
                cols: WORKER_COLS,
                pixel_width: 0,
                pixel_height: 0,
            },
            move || Ok(command),
        )
        .map(|_| id)
    })();
    state.cancel_open(id);
    if spawned.is_ok() {
        if let (Some(env), Some(control)) = (&control_env, app.try_state::<ControlState>()) {
            control.activate_shell(env, id, &TauriAgentHost(app));
        }
    }
    drop(pending);
    spawned
}

pub(crate) fn stop(state: &PtyState, id: u32) -> Result<(), String> {
    let session = state.take(id).ok_or("worker exited")?;
    super::reap(id, session, "worker-stop");
    state.notify_invalidated();
    Ok(())
}

/// Reap only the unpublished process created by this admission. A leaf
/// identifier alone can be reused after a failed workspace transaction.
pub(crate) fn rollback(state: &PtyState, id: u32, target: Option<&super::reconcile::Target>) {
    if let Some(target) = target {
        state.reconcile.remove_target(&target.pane, target);
    }
    if let Some(session) = state.take(id) {
        super::reap(id, session, "worker-rollback");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::{OsStr, OsString};

    #[test]
    fn argv_keeps_brief_as_one_argument_and_sets_local_env() {
        let root = std::env::temp_dir();
        let profile = TrustedProfile::new("claude", "claude").unwrap();
        let brief = "review the staged tab\nsecond line";
        let command = command_for(&profile, None, brief, &root, None).unwrap();
        assert_eq!(
            command.get_argv(),
            &vec![OsString::from("claude"), OsString::from(brief)]
        );
        assert_eq!(command.get_cwd(), Some(&root.as_os_str().to_os_string()));
        assert_eq!(command.get_env("TERM"), Some(OsStr::new("xterm-256color")));
        for key in INHERITED_CONTROL_VARS {
            assert_eq!(command.get_env(key), None, "{key} must not be inherited");
        }
    }

    #[test]
    fn invalid_brief_or_root_is_rejected_without_spawning() {
        let profile = TrustedProfile::new("codex", "codex").unwrap();
        let root = std::env::temp_dir();
        assert!(command_for(&profile, None, "-flag", &root, None).is_err());
        assert!(command_for(&profile, None, "a brief", Path::new("relative/root"), None).is_err());
        let missing = root.join("terax-koma-ui-worker-root-does-not-exist");
        assert!(command_for(&profile, None, "a brief", &missing, None).is_err());
    }

    #[test]
    fn fresh_control_env_owns_credentials_and_launcher_path() {
        let root = std::env::temp_dir();
        let profile = TrustedProfile::new("claude", "claude").unwrap();
        let bin_dir = root.join("terax-koma-ui-worker-bin");
        let env = ShellControlEnv {
            address: "127.0.0.1:4000".into(),
            token: "worker-token".into(),
            pane_id: 17,
            cli_path: Some("/opt/terax/terax-cli".into()),
            cli_bin_dir: Some(bin_dir.clone()),
        };
        let command = command_for(&profile, None, "a brief", &root, Some(&env)).unwrap();
        assert_eq!(
            command.get_env("TERAX_CONTROL_ADDR"),
            Some(OsStr::new("127.0.0.1:4000"))
        );
        assert_eq!(
            command.get_env("TERAX_CONTROL_TOKEN"),
            Some(OsStr::new("worker-token"))
        );
        assert_eq!(command.get_env("TERAX_PANE_ID"), Some(OsStr::new("17")));
        assert_eq!(
            command.get_env("TERAX_CLI"),
            Some(OsStr::new("/opt/terax/terax-cli"))
        );
        let path = command.get_env("PATH").unwrap();
        let first = std::env::split_paths(&path).next();
        assert_eq!(first, Some(bin_dir));
    }
}
