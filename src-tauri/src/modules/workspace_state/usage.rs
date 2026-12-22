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
    Bind,
}

impl Action {
    fn name(self) -> &'static str {
        match self {
            Action::Read => "read",
            Action::Refresh => "refresh",
            Action::Enable => "enable",
            Action::Disable => "disable",
            Action::Clear => "clear",
            Action::Bind => "bind",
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

type Occurrence = (String, Binding);

fn collect_leaf_bindings(
    node: &PaneNode,
    space_id: &str,
    run: &dyn Fn(&str, u32) -> Option<String>,
    out: &mut Vec<Occurrence>,
) {
    match node {
        PaneNode::Leaf {
            pty_id: Some(pty),
            session: Some(session),
            host_id,
            pane_id,
            ..
        } => {
            let provider = session.agent.trim().to_ascii_lowercase();
            let session_id = session.session_id.trim().to_string();
            if provider.is_empty() || session_id.is_empty() {
                return;
            }
            let worker = run(space_id, *pty);
            let host = host_id.as_ref().map(|h| h.as_str().to_string());
            let pane = pane_id.as_ref().map(|p| p.as_str().to_string());
            let duplicate = out.iter().any(|(space, binding)| {
                space == space_id
                    && binding.provider == provider
                    && binding.session == session_id
                    && binding.worker == worker
            });
            if !duplicate {
                out.push((
                    space_id.to_string(),
                    Binding {
                        provider,
                        session: session_id,
                        worker,
                        host,
                        pane,
                    },
                ));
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

fn collect_occurrences(model: &Workspace, workers: &Workers) -> Vec<Occurrence> {
    let run = |space: &str, pty: u32| workers.run_for_pty(space, pty);
    let mut out = Vec::new();
    for space in model.spaces() {
        for tab in &space.tabs {
            if let TabKind::Terminal(terminal) = &tab.kind {
                collect_leaf_bindings(&terminal.tree, &space.meta.id, &run, &mut out);
            }
        }
    }
    out
}

/// Same session bound in another space or to another worker cannot be
/// attributed without guessing; skip it.
fn ambiguous(all: &[Occurrence], space_id: &str, binding: &Binding) -> bool {
    all.iter().any(|(space, other)| {
        other.provider == binding.provider
            && other.session == binding.session
            && (space != space_id || other.worker != binding.worker)
    })
}

fn unambiguous_for(all: &[Occurrence], space_id: &str) -> Vec<Binding> {
    all.iter()
        .filter(|(space, binding)| space == space_id && !ambiguous(all, space_id, binding))
        .map(|(_, binding)| binding.clone())
        .collect()
}

fn collect_bindings(model: &Workspace, space_id: &str, workers: &Workers) -> Vec<Binding> {
    unambiguous_for(&collect_occurrences(model, workers), space_id)
}

type EndingLeaf = (String, String, Option<String>, Option<String>);

fn ending_leaf(node: &PaneNode, pty_id: u32) -> Option<EndingLeaf> {
    match node {
        PaneNode::Leaf {
            pty_id: Some(pty),
            session: Some(session),
            host_id,
            pane_id,
            ..
        } if *pty == pty_id => {
            let provider = session.agent.trim().to_ascii_lowercase();
            let session_id = session.session_id.trim().to_string();
            (provider != "" && session_id != "").then(|| {
                (
                    provider,
                    session_id,
                    host_id.as_ref().map(|h| h.as_str().to_string()),
                    pane_id.as_ref().map(|p| p.as_str().to_string()),
                )
            })
        }
        PaneNode::Leaf { .. } => None,
        PaneNode::Split { children, .. } => children.iter().find_map(|child| ending_leaf(child, pty_id)),
    }
}

#[cfg(test)]
fn ending_leaf_session(node: &PaneNode, pty_id: u32) -> Option<(String, String)> {
    ending_leaf(node, pty_id).map(|(provider, session, _, _)| (provider, session))
}

/// Capture the scan inputs for the single leaf whose session identity is about
/// to change: the ending leaf on a clear, the newly bound leaf on a bind. Only
/// that leaf's binding is returned, never other sessions.
pub(super) fn finish_target(
    model: &Workspace,
    workspace_path: &Path,
    pty_id: u32,
    workers: &Workers,
) -> Option<(PathBuf, PathBuf, Vec<Binding>)> {
    let all = collect_occurrences(model, workers);
    let mut ending: Vec<(String, String, Binding)> = Vec::new();
    for space in model.spaces() {
        if !space.meta.env.is_local() || model.is_remote_preserved(&space.meta.id) {
            continue;
        }
        let session = space.tabs.iter().find_map(|tab| match &tab.kind {
            TabKind::Terminal(terminal) => ending_leaf(&terminal.tree, pty_id),
            _ => None,
        });
        if let Some((provider, session_id, host, pane)) = session {
            let Some(root) = space
                .meta
                .root
                .clone()
                .filter(|root| !root.is_empty() && Path::new(root).is_absolute())
            else {
                continue;
            };
            ending.push((
                space.meta.id.clone(),
                root,
                Binding {
                    provider,
                    session: session_id,
                    worker: workers.run_for_pty(&space.meta.id, pty_id),
                    host,
                    pane,
                },
            ));
        }
    }
    if ending.len() != 1 {
        return None;
    }
    let (space_id, root, binding) = ending.pop()?;
    if ambiguous(&all, &space_id, &binding) {
        return None;
    }
    let path = ledger_path(workspace_path, &space_id, &root).ok()?;
    Some((path, PathBuf::from(root), vec![binding]))
}

fn should_finish(path: &Path) -> bool {
    crate::modules::agent_usage::is_enabled(path)
}

pub(super) fn finish_scan(path: PathBuf, root: PathBuf, bindings: Vec<Binding>) {
    // Absent or disabled store means usage is known OFF: skip before spawning.
    if !should_finish(&path) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let _ = fs::blocking(move || {
            run_ledger(&path, &root, bindings, "finish", false).map(|_| ())
        })
        .await;
    });
}

/// Open or close the ownership window. Nothing is written when usage is off.
pub(super) fn window_scan(path: PathBuf, root: PathBuf, bindings: Vec<Binding>) {
    if !should_finish(&path) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let _ = fs::blocking(move || {
            run_ledger(&path, &root, bindings, "bind", false).map(|_| ())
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
    use terax_state::workspace::{
        AgentSessionRef, HostId, PaneId, PaneNode, WorkspaceCommand, WorkspaceEnv,
    };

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

    fn test_leaf(pty: u32, agent: &str, session_id: &str) -> PaneNode {
        let mut leaf = PaneNode::leaf(1, None);
        if let PaneNode::Leaf {
            session, pty_id, ..
        } = &mut leaf
        {
            *session = Some(AgentSessionRef {
                agent: agent.into(),
                session_id: session_id.into(),
            });
            *pty_id = Some(pty);
        }
        leaf
    }

    fn test_binding(provider: &str, session: &str, worker: Option<&str>) -> Binding {
        Binding {
            provider: provider.into(),
            session: session.into(),
            worker: worker.map(str::to_string),
            host: None,
            pane: None,
        }
    }

    #[test]
    fn bindings_follow_live_leaf_sessions_and_worker_runs() {
        let leaf = test_leaf(7, "Claude", "sess-1");
        let duplicate = test_leaf(8, "claude", "sess-1");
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
        let (space, binding) = &out[0];
        assert_eq!(space, "sp");
        assert_eq!(binding.provider, "claude");
        assert_eq!(binding.session, "sess-1");
        assert_eq!(binding.worker.as_deref(), Some("run-1"));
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
        assert_eq!(out.len(), 1, "same workspace/provider/session/worker deduped");
    }

    #[test]
    fn ambiguous_session_across_spaces_or_workers_is_skipped() {
        let across_spaces = vec![
            ("sp-a".to_string(), test_binding("claude", "sess-1", None)),
            ("sp-b".to_string(), test_binding("claude", "sess-1", None)),
        ];
        assert!(unambiguous_for(&across_spaces, "sp-a").is_empty());
        assert!(unambiguous_for(&across_spaces, "sp-b").is_empty());

        let across_workers = vec![
            ("sp-a".to_string(), test_binding("claude", "sess-1", Some("run-1"))),
            ("sp-a".to_string(), test_binding("claude", "sess-1", Some("run-2"))),
        ];
        assert!(unambiguous_for(&across_workers, "sp-a").is_empty());

        let distinct = vec![
            ("sp-a".to_string(), test_binding("claude", "sess-1", Some("run-1"))),
            ("sp-b".to_string(), test_binding("claude", "sess-2", None)),
        ];
        assert_eq!(unambiguous_for(&distinct, "sp-a").len(), 1);
        assert_eq!(unambiguous_for(&distinct, "sp-b").len(), 1);
    }

    #[test]
    fn ending_leaf_only_returns_the_cleared_pty_session() {
        let tree = PaneNode::Split {
            id: 3,
            dir: SplitDir::Row,
            children: vec![
                test_leaf(7, "Claude", "sess-1"),
                test_leaf(8, "codex", "sess-2"),
            ],
            ratios: vec![0.5, 0.5],
            sizes: Vec::new(),
        };
        assert_eq!(
            ending_leaf_session(&tree, 7),
            Some(("claude".into(), "sess-1".into()))
        );
        assert_eq!(
            ending_leaf_session(&tree, 8),
            Some(("codex".into(), "sess-2".into()))
        );
        assert_eq!(ending_leaf_session(&tree, 9), None);
        let other = PaneNode::Split {
            id: 4,
            dir: SplitDir::Row,
            children: vec![test_leaf(7, "claude", "sess-1")],
            ratios: vec![1.0],
            sizes: Vec::new(),
        };
        let all = vec![
            ("sp-a".to_string(), test_binding("claude", "sess-1", None)),
            ("sp-b".to_string(), test_binding("claude", "sess-1", None)),
        ];
        assert!(ambiguous(&all, "sp-a", &test_binding("claude", "sess-1", None)));
        assert!(!ambiguous(
            &[("sp-a".to_string(), test_binding("claude", "sess-1", Some("run-1")))],
            "sp-a",
            &test_binding("claude", "sess-1", Some("run-1"))
        ));
        // Only the ending binding would be returned, not unrelated sibling sessions.
        assert_eq!(
            ending_leaf_session(&other, 7),
            Some(("claude".into(), "sess-1".into()))
        );
    }

    #[test]
    fn finish_skips_store_that_is_missing_or_disabled() {
        let dir = std::env::temp_dir().join(format!(
            "terax-usage-scope-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("usage.json");
        let root = dir.join("root");
        std::fs::create_dir_all(&root).unwrap();
        assert!(!should_finish(&path));

        let bindings = vec![test_binding("claude", "sess-1", None)];
        run_ledger(&path, &root, bindings.clone(), "enable", false).unwrap();
        assert!(should_finish(&path));
        run_ledger(&path, &root, vec![], "disable", false).unwrap();
        assert!(!should_finish(&path));

        // Missing store returns before spawning any scan task.
        finish_scan(dir.join("missing.json"), root, bindings);
    }

    fn space_with_tab(model: &mut Workspace, name: &str, root: &str) -> String {
        model
            .apply(
                WorkspaceCommand::CreateSpace {
                    name: name.to_owned(),
                    root: Some(root.to_owned()),
                    env: WorkspaceEnv::Local,
                },
                1.0,
            )
            .unwrap();
        let space = model.active_id().unwrap().to_owned();
        model
            .apply(
                WorkspaceCommand::OpenTab {
                    space_id: space.clone(),
                    tab: terax_state::workspace::OpenTab::Terminal {
                        cwd: Some(root.to_owned()),
                        blocks: false,
                        private: false,
                        shell: None,
                    },
                    activate: true,
                },
                1.0,
            )
            .unwrap()
            .unwrap();
        space
    }

    fn bind_leaf(model: &mut Workspace, space: &str, pty: u32, agent: &str, session: &str, pane: &str) {
        let mut host = None;
        for s in model.spaces_mut() {
            if s.meta.id != space {
                continue;
            }
            for tab in &mut s.tabs {
                if let TabKind::Terminal(terminal) = &mut tab.kind {
                    if let PaneNode::Leaf {
                        pty_id,
                        session: slot,
                        host_id,
                        pane_id,
                        ..
                    } = &mut terminal.tree
                    {
                        *pty_id = Some(pty);
                        *slot = Some(AgentSessionRef {
                            agent: agent.into(),
                            session_id: session.into(),
                        });
                        *host_id = Some(HostId("host-1".into()));
                        *pane_id = Some(PaneId(pane.into()));
                        host = Some(());
                    }
                }
            }
        }
        assert!(host.is_some(), "space {space} has no terminal leaf");
    }

    #[test]
    fn two_workspaces_attribute_only_their_own_leaves() {
        let mut model = Workspace::new();
        let a = space_with_tab(&mut model, "A", "/repo/a");
        let b = space_with_tab(&mut model, "B", "/repo/b");
        bind_leaf(&mut model, &a, 11, "claude", "sess-a", "pane-a");
        bind_leaf(&mut model, &b, 22, "codex", "sess-b", "pane-b");
        let workers = Workers::default();
        let a_bindings = collect_bindings(&model, &a, &workers);
        let b_bindings = collect_bindings(&model, &b, &workers);
        assert_eq!(a_bindings.len(), 1);
        assert_eq!(a_bindings[0].session, "sess-a");
        assert_eq!(a_bindings[0].host.as_deref(), Some("host-1"));
        assert_eq!(a_bindings[0].pane.as_deref(), Some("pane-a"));
        assert_eq!(b_bindings.len(), 1);
        assert_eq!(b_bindings[0].session, "sess-b");
        assert_eq!(b_bindings[0].pane.as_deref(), Some("pane-b"));
        // A does not see B's session and vice versa.
        assert!(a_bindings.iter().all(|x| x.session != "sess-b"));
        assert!(b_bindings.iter().all(|x| x.session != "sess-a"));
    }

    #[test]
    fn two_workers_same_provider_are_kept_apart_by_run_id() {
        let mut model = Workspace::new();
        let space = space_with_tab(&mut model, "A", "/repo/a");
        // Two leaves in the same tab tree, same provider, distinct worker runs.
        {
            let s = &mut model.spaces_mut()[0];
            for tab in &mut s.tabs {
                if let TabKind::Terminal(terminal) = &mut tab.kind {
                    let mut left = test_leaf(1, "claude", "sess-1");
                    let mut right = test_leaf(2, "claude", "sess-2");
                    for (leaf, pane) in [(&mut left, "p1"), (&mut right, "p2")] {
                        if let PaneNode::Leaf { pane_id, .. } = leaf {
                            *pane_id = Some(PaneId(pane.into()));
                        }
                    }
                    terminal.tree = PaneNode::Split {
                        id: 9,
                        dir: SplitDir::Row,
                        children: vec![left, right],
                        ratios: vec![0.5, 0.5],
                        sizes: Vec::new(),
                    };
                }
            }
        }
        let workers = Workers::default();
        let bindings = collect_bindings(&model, &space, &workers);
        assert_eq!(bindings.len(), 2, "same provider, distinct sessions both attributed");
        assert_eq!(bindings[0].provider, "claude");
        assert_eq!(bindings[1].provider, "claude");
        assert_ne!(bindings[0].session, bindings[1].session);
    }

    #[test]
    fn reused_session_id_alone_does_not_merge_two_workspaces() {
        // Same provider+session id live in two spaces: ambiguous, neither attributed.
        let mut model = Workspace::new();
        let a = space_with_tab(&mut model, "A", "/repo/a");
        let b = space_with_tab(&mut model, "B", "/repo/b");
        bind_leaf(&mut model, &a, 11, "claude", "same-id", "pane-a");
        bind_leaf(&mut model, &b, 22, "claude", "same-id", "pane-b");
        let workers = Workers::default();
        assert!(collect_bindings(&model, &a, &workers).is_empty());
        assert!(collect_bindings(&model, &b, &workers).is_empty());
    }

    #[test]
    fn tab_rename_does_not_change_attribution() {
        let mut model = Workspace::new();
        let space = space_with_tab(&mut model, "A", "/repo/a");
        bind_leaf(&mut model, &space, 11, "claude", "sess-a", "pane-a");
        let workers = Workers::default();
        let before = collect_bindings(&model, &space, &workers);
        let tab_id = model.spaces()[0].tabs[0].id.clone();
        model
            .apply(
                WorkspaceCommand::RenameTab {
                    tab_id,
                    title: "renamed-title".into(),
                },
                2.0,
            )
            .unwrap();
        let after = collect_bindings(&model, &space, &workers);
        assert_eq!(before.len(), 1);
        assert_eq!(after.len(), 1);
        assert_eq!(after[0].provider, "claude");
        assert_eq!(after[0].session, "sess-a");
        assert_eq!(after[0].pane.as_deref(), Some("pane-a"));
    }

    #[test]
    fn profile_change_has_no_trustworthy_key_so_no_field_is_invented() {
        // The host exposes no account profile key; attribution must not invent
        // one. Binding carries only evidence the host actually has.
        let mut model = Workspace::new();
        let space = space_with_tab(&mut model, "A", "/repo/a");
        bind_leaf(&mut model, &space, 11, "claude", "sess-a", "pane-a");
        let workers = Workers::default();
        let bindings = collect_bindings(&model, &space, &workers);
        assert_eq!(bindings.len(), 1);
        // Provider/session/host/pane present; no profile field exists to fake.
        assert_eq!(bindings[0].provider, "claude");
        assert_eq!(bindings[0].session, "sess-a");
    }
}
