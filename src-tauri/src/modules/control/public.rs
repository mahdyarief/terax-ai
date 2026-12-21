use super::*;
use crate::modules::workspace_state::{public_context, worker_host::public_agent, ControlContext};
use terax_control_protocol::public::{validate, OPS};

fn scope(
    app: &tauri::AppHandle,
    request: &ControlRequest,
    credential: Option<u32>,
) -> Option<(ControlContext, String, u32)> {
    let pane = request.caller.pane_id?;
    let target = TauriAgentHost(app).pane(pane, Some(credential?))?;
    let scope = public_context(app, pane).ok()?;
    (target.owner.as_ref() == scope.0.window_id).then_some(scope)
}

pub(super) fn operations(
    app: &tauri::AppHandle,
    request: &ControlRequest,
    credential: Option<u32>,
) -> Vec<String> {
    if scope(app, request, credential).is_none() {
        return vec![];
    }
    let mut ops: Vec<_> = OPS.iter().map(|s| s.to_string()).collect();
    if let (Some(pane), Some(pty)) = (request.caller.pane_id, credential) {
        if let Ok(Value::Array(extra)) = public_agent(app, pane, pty, "", &Value::Null) {
            ops.extend(extra.iter().filter_map(|v| v.as_str().map(str::to_owned)));
        }
    }
    ops
}

fn scoped_file(root: &Path, path: &Path) -> Option<PathBuf> {
    if !root.is_absolute() || !path.is_absolute() {
        return None;
    }
    let root = dunce::canonicalize(root).ok()?;
    let file = dunce::canonicalize(path).ok()?;
    (file.starts_with(root) && file.is_file()).then_some(file)
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Call {
    op: String,
    args: Value,
}

pub(super) fn dispatch(
    mut request: ControlRequest,
    app: &tauri::AppHandle,
    state: &ControlState,
    credential: Option<u32>,
) -> ControlResponse {
    let id = request.id.clone();
    let fail = |code: &str| ControlResponse::failure(id.clone(), code, "Public operation rejected");
    let Some((context, root, epoch)) = scope(app, &request, credential) else {
        return fail("no_context");
    };
    let Ok(Call { op, args }) = serde_json::from_value(request.params.take()) else {
        return fail("invalid_params");
    };
    let mut args = match validate(&op, args) {
        Ok(args) => args,
        Err(code) => return fail(code.split(':').next().unwrap_or("invalid_params")),
    };
    if !OPS.contains(&op.as_str()) {
        let (Some(pane), Some(pty)) = (request.caller.pane_id, credential) else {
            return fail("no_context");
        };
        return match public_agent(app, pane, pty, &op, &args) {
            Ok(result) => ControlResponse::success(id, result),
            Err(e) => fail(match e.as_str() {
                "stale_context" | "unsupported" | "not_found" | "ambiguous_name"
                | "unknown_role" | "queue_full" | "request_conflict" => &e,
                _ => "permission_denied",
            }),
        };
    }
    if op == "get_context" {
        return ControlResponse::success(
            id,
            json!({"spaceId":context.space_id,"host":"local","paneId":request.caller.pane_id,"tabId":context.tab_id}),
        );
    }
    let Some(path) = args["path"]
        .as_str()
        .and_then(|p| scoped_file(Path::new(&root), Path::new(p)))
    else {
        return fail("path_not_accessible");
    };
    if !app
        .state::<workspace::WorkspaceRegistry>()
        .is_authorized(&path)
    {
        return fail("path_not_accessible");
    }
    args["path"] = json!(fs::to_canon(path));
    request.params = args;
    let Some((now, current, latest)) = scope(app, &request, credential) else {
        return fail("no_context");
    };
    if current != root
        || latest != epoch
        || now.space_id != context.space_id
        || now.tab_id != context.tab_id
        || now.window_id != context.window_id
    {
        return fail("stale_context");
    }
    request.method = op;
    forward_in_context(request, app, state, FRONTEND_TIMEOUT, context)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn file_is_scoped_to_origin_even_for_matching_names() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        for root in [&a, &b] {
            std::fs::write(root.path().join("same"), "").unwrap();
        }
        assert!(scoped_file(a.path(), &a.path().join("same")).is_some());
        assert!(scoped_file(a.path(), &b.path().join("same")).is_none());
        assert!(scoped_file(a.path(), Path::new("same")).is_none());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(b.path(), a.path().join("link")).unwrap();
            assert!(scoped_file(a.path(), &a.path().join("link/same")).is_none());
        }
    }
}
