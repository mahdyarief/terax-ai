//! Local-only usage dashboard host: private per-workspace ledger next to the
//! team store, bound to live terminal session refs and worker runs.
use super::worker_host::{Caller, Workers};
use super::{workspace_app, WorkspaceService};
use crate::modules::agent_usage::{execute as run_ledger, Binding};
use crate::modules::fs;
use crate::modules::web_remote::WebRemoteState;
use serde::Deserialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Webview};
use terax_state::workspace::{PaneNode, SpaceMeta, TabKind, Workspace};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    space_id: String,
    action: Action,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum Action {
    Read,
    Refresh,
    Enable,
    Disable,
    Clear,
}

impl Action {
    fn name(self) -> &'static str {
        match self {
            Action::Read => "read",
            Action::Refresh => "refresh",
            Action::Enable => "enable",
            Action::Disable => "disable",
            Action::Clear => "clear",
        }
    }

    fn browser_allowed(self) -> bool {
        matches!(self, Action::Read | Action::Refresh)
    }
}

struct Auth {
    show_quota: bool,
}

struct Plan {
    path: PathBuf,
    root: PathBuf,
    bindings: Vec<Binding>,
    show_quota: bool,
}

fn parse_request(input: Value) -> Result<Request, String> {
    let request: Request = serde_json::from_value(input).map_err(|_| "invalid_request")?;
    if request.space_id.trim().is_empty() {
        return Err("invalid_request".into());
    }
    Ok(request)
}

/// Desktop callers must own the space's window; browsers are limited to
/// row reads and need the per-device `usage_read` grant. Quota visibility
/// is separate (`usage_quota`) and always on for desktop.
fn authorize(app: &AppHandle, caller: &Caller, meta: &SpaceMeta, action: Action) -> Result<Auth, String> {
    match caller {
        Caller::Desktop(label) => {
            if meta.window() != label {
                return Err("wrong workspace window".into());
            }
            Ok(Auth { show_quota: true })
        }
        Caller::Browser(scope) => {
            if !action.browser_allowed() {
                return Err("permission denied".into());
            }
            if !scope.space_ids.contains(&meta.id) {
                return Err("not granted".into());
            }
            let grant = app
                .state::<WebRemoteState>()
                .devices()
                .orchestration_grant(&scope.device_id, scope.grant_epoch, &meta.id)
                .filter(|g| g.usage_read)
                .ok_or("usage permission required")?;
            Ok(Auth { show_quota: grant.usage_quota })
        }
    }
}

fn local_root<'a>(model: &'a Workspace, space_id: &str) -> Result<(&'a SpaceMeta, String), String> {
    let meta = &model
        .spaces()
        .iter()
        .find(|space| space.meta.id == space_id)
        .ok_or("unknown workspace")?
        .meta;
    if !meta.env.is_local() || model.is_remote_preserved(&meta.id) {
        return Err("local workspace root required".into());
    }
    let root = meta
        .root
        .as_deref()
        .filter(|root| !root.is_empty() && Path::new(root).is_absolute())
        .ok_or("local workspace root required")?
        .to_string();
    Ok((meta, root))
}

fn ledger_path(workspace: &Path, space_id: &str, root: &str) -> Result<PathBuf, String> {
    let key = super::worker_request::fingerprint((space_id, root))?;
    Ok(workspace.with_file_name(format!("usage-{key}.json")))
}

fn collect_leaf_bindings(
    node: &PaneNode,
    space_id: &str,
    run: &dyn Fn(&str, u32) -> Option<String>,
    out: &mut Vec<Binding>,
) {
    match node {
        PaneNode::Leaf {
            pty_id: Some(pty),
            session: Some(session),
            ..
        } => {
            let provider = session.agent.trim().to_ascii_lowercase();
            let session_id = session.session_id.trim().to_string();
            if provider.is_empty() || session_id.is_empty() {
                return;
            }
            let worker = run(space_id, *pty);
            if !out.iter().any(|b| {
                b.provider == provider && b.session == session_id && b.worker == worker
            }) {
                out.push(Binding {
                    provider,
                    session: session_id,
                    worker,
                });
            }
        }
        PaneNode::Leaf { .. } => {}
        PaneNode::Split { children, .. } => {
            for child in children {
                collect_leaf_bindings(child, space_id, run, out);
            }
        }
    }
}

fn collect_bindings(model: &Workspace, space_id: &str, workers: &Workers) -> Vec<Binding> {
    let run = |space: &str, pty: u32| workers.run_for_pty(space, pty);
    let mut out = Vec::new();
    for space in model.spaces().iter().filter(|space| space.meta.id == space_id) {
        for tab in &space.tabs {
            if let TabKind::Terminal(terminal) = &tab.kind {
                collect_leaf_bindings(&terminal.tree, space_id, &run, &mut out);
            }
        }
    }
    out
}

fn leaf_has_session(node: &PaneNode, pty_id: u32) -> bool {
    match node {
        PaneNode::Leaf {
            pty_id: Some(pty),
            session: Some(_),
            ..
        } => *pty == pty_id,
        PaneNode::Leaf { .. } => false,
        PaneNode::Split { children, .. } => children.iter().any(|c| leaf_has_session(c, pty_id)),
    }
}

/// Capture the scan inputs for a leaf whose session identity is about to be
/// cleared. Returns None unless a session was actually bound in a local space.
pub(super) fn finish_target(
    model: &Workspace,
    workspace_path: &Path,
    pty_id: u32,
    workers: &Workers,
) -> Option<(PathBuf, PathBuf, Vec<Binding>)> {
    for space in model.spaces() {
        if !space.meta.env.is_local() || model.is_remote_preserved(&space.meta.id) {
            continue;
        }
        let bound = space.tabs.iter().any(|tab| match &tab.kind {
            TabKind::Terminal(terminal) => leaf_has_session(&terminal.tree, pty_id),
            _ => false,
        });
        if !bound {
            continue;
        }
        let root = space
            .meta
            .root
            .clone()
            .filter(|root| !root.is_empty() && Path::new(root).is_absolute())?;
        let path = ledger_path(workspace_path, &space.meta.id, &root).ok()?;
        let bindings = collect_bindings(model, &space.meta.id, workers);
        return Some((path, PathBuf::from(root), bindings));
    }
    None
}

pub(super) fn finish_scan(path: PathBuf, root: PathBuf, bindings: Vec<Binding>) {
    tauri::async_runtime::spawn(async move {
        let _ = fs::blocking(move || {
            run_ledger(&path, &root, bindings, "finish", false).map(|_| ())
        })
        .await;
    });
}

fn execute_request(app: &AppHandle, caller: &Caller, request: &Request) -> Result<Value, String> {
    let service = app.state::<WorkspaceService>();
    let plan = service.with_session(|session| {
        let (meta, root) = local_root(&session.model, &request.space_id)?;
        let auth = authorize(app, caller, meta, request.action)?;
        let path = ledger_path(&session.path, &request.space_id, &root)?;
        let workers = app.state::<Mutex<Workers>>();
        let host = workers.lock().map_err(|_| "worker registry unavailable")?;
        let bindings = collect_bindings(&session.model, &request.space_id, &host);
        Ok(Plan {
            path,
            root: PathBuf::from(root),
            bindings,
            show_quota: auth.show_quota,
        })
    })?;
    // The session lock is released for disk IO.
    let result = run_ledger(
        &plan.path,
        &plan.root,
        plan.bindings,
        request.action.name(),
        plan.show_quota,
    )?;
    // Recheck window ownership, grant epoch and space root after IO.
    let still_valid = service.with_session(|session| {
        Ok(match local_root(&session.model, &request.space_id) {
            Ok((meta, root)) => {
                authorize(app, caller, meta, request.action).is_ok()
                    && ledger_path(&session.path, &request.space_id, &root)
                        .ok()
                        .as_deref()
                        == Some(plan.path.as_path())
            }
            Err(_) => false,
        })
    })?;
    if !still_valid {
        return Err("stale_context".into());
    }
    Ok(result)
}

#[tauri::command]
pub(crate) async fn agent_usage_snapshot(
    webview: Webview,
    request: Value,
) -> Result<Value, String> {
    let app = workspace_app(&webview)?;
    let caller = Caller::Desktop(webview.label().to_owned());
    dispatch(app, caller, request).await
}

pub(crate) async fn dispatch(
    app: AppHandle,
    caller: Caller,
    input: Value,
) -> Result<Value, String> {
    let request = parse_request(input)?;
    fs::blocking(move || execute_request(&app, &caller, &request)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use terax_state::workspace::pane::SplitDir;
    use terax_state::workspace::{AgentSessionRef, PaneNode};

    #[test]
    fn request_is_strict() {
        let ok = parse_request(serde_json::json!({"spaceId":"sp","action":"refresh"})).unwrap();
        assert_eq!(ok.action, Action::Refresh);
        assert_eq!(ok.action.name(), "refresh");
        for action in [
            ("read", Action::Read),
            ("enable", Action::Enable),
            ("disable", Action::Disable),
            ("clear", Action::Clear),
        ] {
            assert_eq!(
                parse_request(serde_json::json!({"spaceId":"sp","action":action.0}))
                    .unwrap()
                    .action,
                action.1
            );
        }
        assert!(parse_request(serde_json::json!({"action":"read"})).is_err());
        assert!(parse_request(serde_json::json!({"spaceId":"sp"})).is_err());
        assert!(parse_request(serde_json::json!({"spaceId":"sp","action":"nope"})).is_err());
        assert!(parse_request(serde_json::json!({
            "spaceId":"sp","action":"read","extra":1
        }))
        .is_err());
        assert!(parse_request(serde_json::json!({"spaceId":" ","action":"read"})).is_err());
    }

    #[test]
    fn browser_actions_are_read_only() {
        assert!(Action::Read.browser_allowed());
        assert!(Action::Refresh.browser_allowed());
        for action in [Action::Enable, Action::Disable, Action::Clear] {
            assert!(!action.browser_allowed());
        }
    }

    #[test]
    fn ledger_sits_next_to_team_store_with_the_same_fingerprint() {
        let workspace = Path::new("/data/workspace.json");
        let team = super::super::team_store::path(workspace, "sp-a", "/repo").unwrap();
        let usage = ledger_path(workspace, "sp-a", "/repo").unwrap();
        assert_eq!(usage.parent(), team.parent());
        let team_name = team.file_name().unwrap().to_str().unwrap();
        let usage_name = usage.file_name().unwrap().to_str().unwrap();
        assert!(team_name.starts_with("workers-"));
        assert!(usage_name.starts_with("usage-"));
        assert_eq!(&team_name["workers-".len()..], &usage_name["usage-".len()..]);
        assert_ne!(
            ledger_path(workspace, "sp-b", "/repo").unwrap(),
            usage
        );
        assert_ne!(ledger_path(workspace, "sp-a", "/other").unwrap(), usage);
    }

    #[test]
    fn bindings_follow_live_leaf_sessions_and_worker_runs() {
        let mut leaf = PaneNode::leaf(1, None);
        if let PaneNode::Leaf {
            session, pty_id, ..
        } = &mut leaf
        {
            *session = Some(AgentSessionRef {
                agent: "Claude".into(),
                session_id: "sess-1".into(),
            });
            *pty_id = Some(7);
        }
        let mut duplicate = PaneNode::leaf(2, None);
        if let PaneNode::Leaf {
            session, pty_id, ..
        } = &mut duplicate
        {
            *session = Some(AgentSessionRef {
                agent: "claude".into(),
                session_id: "sess-1".into(),
            });
            *pty_id = Some(8);
        }
        let mut out = Vec::new();
        collect_leaf_bindings(
            &leaf,
            "sp",
            &|space: &str, pty: u32| -> Option<String> {
                (space == "sp" && pty == 7).then(|| "run-1".to_string())
            },
            &mut out,
        );
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].provider, "claude");
        assert_eq!(out[0].session, "sess-1");
        assert_eq!(out[0].worker.as_deref(), Some("run-1"));
        let tree = PaneNode::Split {
            id: 3,
            dir: SplitDir::Row,
            children: vec![leaf, duplicate],
            ratios: vec![0.5, 0.5],
            sizes: Vec::new(),
        };
        let mut out = Vec::new();
        collect_leaf_bindings(
            &tree,
            "sp",
            &|_: &str, _: u32| -> Option<String> { None },
            &mut out,
        );
        assert_eq!(out.len(), 1, "same provider/session deduped");
    }
}
