//! One service for native workspace windows and scoped browser documents.
use super::worker_request::{batch_digest, fingerprint, resolve, Action, Request};
use super::*;
use crate::modules::{agent_tasks::*, web_remote::WebRemoteState};
use serde_json::{json, Value};
use std::collections::HashMap;

struct Ticket {
    batch: ReservedBatch,
    key: String,
    digest: String,
    deadline: u64,
    consumed: bool,
}
struct Live {
    space: String,
    tab: u32,
    pane: u32,
    pty: u32,
    name: String,
    revision: u64,
    manual: bool,
    epoch: u64,
}
#[derive(Default)]
pub(crate) struct Workers {
    registry: Registry,
    tickets: HashMap<String, Ticket>,
    live: HashMap<String, Live>,
}
pub(crate) enum Caller {
    Desktop(String),
    Browser(AccessScope),
}
impl Caller {
    fn context(&self, app: &AppHandle, meta: &SpaceMeta) -> Result<(String, Permissions), String> {
        let mut permissions = Permissions::none();
        let session = match self {
            Caller::Desktop(label) => {
                if meta.window() != label {
                    return Err("wrong workspace window".into());
                }
                permissions = permissions
                    .allow(Permission::Assign)
                    .allow(Permission::Approve)
                    .allow(Permission::Takeover);
                fingerprint(("desktop", label))?
            }
            Caller::Browser(scope) => {
                if !scope.space_ids.contains(&meta.id) {
                    return Err("not granted".into());
                }
                let grant = app
                    .state::<WebRemoteState>()
                    .devices()
                    .orchestration_grant(&scope.device_id, scope.grant_epoch, &meta.id)
                    .filter(|g| g.view)
                    .ok_or("view permission required")?;
                if grant.assign {
                    permissions = permissions.allow(Permission::Assign);
                }
                if grant.approve {
                    permissions = permissions.allow(Permission::Approve);
                }
                if grant.takeover {
                    permissions = permissions.allow(Permission::Takeover);
                }
                fingerprint((
                    "browser",
                    &scope.device_id,
                    &scope.session_id,
                    &scope.document_id,
                    scope.grant_epoch,
                ))?
            }
        };
        Ok((session, permissions))
    }
}
fn failure(e: RegistryError) -> String {
    e.code().into()
}
fn clock() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

impl Workers {
    fn refresh(&mut self, app: &AppHandle, view: &HostView, model: &Workspace) {
        let state = app.state::<PtyState>();
        self.live.retain(|id, run| {
            if run.space != view.scope.space_id {
                return true;
            }
            if state.pane_target(run.pane, Some(run.pty)).is_none() {
                let _ = self.registry.record_exit(view, id, &run.pty.to_string());
                return false;
            }
            if view.activation_epoch != run.epoch
                || terminal_leaf(model, run.tab, run.pane)
                    .is_none_or(|(t, m)| t.private || m.id != run.space)
            {
                run.manual = true;
            }
            true
        });
        self.tickets.retain(|_, v| v.deadline >= view.now_ms);
    }

    fn snapshot(&self, view: &HostView) -> Value {
        let mut runs = Vec::new();
        for (id, run) in &self.live {
            if run.space != view.scope.space_id {
                continue;
            }
            runs.push(
                json!({"runId":id,"tabId":run.tab,"tabName":run.name,"revision":run.revision,
                "status":if run.manual{"manual"}else{"running"},
                "canTakeover":!run.manual && view.permissions.allows(Permission::Takeover)}),
            );
        }
        runs.sort_by_key(|r| r["tabId"].as_u64());
        json!({"runs":runs})
    }
}

#[tauri::command]
pub(crate) async fn orchestration_workers(
    webview: Webview,
    request: Value,
) -> Result<Value, String> {
    let app = workspace_app(&webview)?;
    dispatch(app, Caller::Desktop(webview.label().to_owned()), request).await
}

pub(crate) async fn dispatch(
    app: AppHandle,
    caller: Caller,
    input: Value,
) -> Result<Value, String> {
    let req: Request = serde_json::from_value(input).map_err(|_| "invalid_request")?;
    fs::blocking(move || execute(&app, &caller, req)).await
}

fn execute(app: &AppHandle, caller: &Caller, req: Request) -> Result<Value, String> {
    let service = app.state::<WorkspaceService>();
    let state = app.state::<Mutex<Workers>>();
    let members = match &req.action {
        Action::Reserve { members, .. } | Action::Approve { members, .. } => Some(members),
        _ => None,
    };
    let profiles = members
        .map(|items| resolve(items))
        .transpose()?
        .unwrap_or_default();
    // Release the workspace lock between admissions so OFF can cancel pending work.
    let count = if matches!(&req.action, Action::Approve { .. }) {
        profiles.len()
    } else {
        1
    };
    let mut result = Value::Null;
    let mut replay = false;
    for i in 0..count {
        result = service.with_session(|s| {
            if s.stamp.boot_id.as_str() != req.boot_id {
                return Err("stale_context".into());
            }
            let meta = &s
                .model
                .spaces()
                .iter()
                .find(|sp| sp.meta.id == req.space_id)
                .ok_or("unknown space")?
                .meta;
            let (session, permissions) = caller.context(app, meta)?;
            let pref = meta.orchestration.unwrap_or_default();
            if !pref.enabled {
                return Err("orchestration_disabled".into());
            }
            if u64::from(pref.activation_epoch) != req.activation_epoch {
                return Err("stale_context".into());
            }
            let scope = SpaceScope::new(&req.boot_id, &req.space_id, &session).map_err(failure)?;
            let view = HostView {
                scope: &scope,
                enabled: true,
                activation_epoch: req.activation_epoch,
                permissions,
                now_ms: clock(),
            };
            let mut host = state.lock().map_err(|_| "worker registry unavailable")?;
            host.registry.observe_control(&view).map_err(failure)?;
            host.refresh(app, &view, &s.model);
            let key = |id: &str| fingerprint((&session, &req.space_id, req.activation_epoch, id));
            let mut response = host.snapshot(&view);
            let root = meta.root.as_deref().unwrap_or_default();
            match &req.action {
                Action::List => {}
                Action::Takeover { run_id, revision } => {
                    let live = host
                        .live
                        .get_mut(run_id)
                        .filter(|r| r.space == req.space_id && !r.manual)
                        .ok_or("stale_context")?;
                    if live.revision != *revision {
                        return Err("stale_context".into());
                    }
                    let changed = host
                        .registry
                        .takeover(&view, run_id, *revision)
                        .map_err(failure)?;
                    let run = host.live.get_mut(run_id).ok_or("stale_context")?;
                    run.manual = true;
                    run.revision = changed.worker_revision;
                    response = host.snapshot(&view);
                }
                Action::Reserve {
                    request_id,
                    members,
                } => {
                    if !permissions.allows(Permission::Approve)
                        || !permissions.allows(Permission::Assign)
                    {
                        return Err("assign and approve required".into());
                    }
                    if !meta.env.is_local()
                        || s.model.is_remote_preserved(&meta.id)
                        || !Path::new(root).is_absolute()
                    {
                        return Err("local workspace root required".into());
                    }
                    let digest =
                        batch_digest(root, members, &profiles, &session, req.activation_epoch)?;
                    let key = key(request_id)?;
                    let deadline = view.now_ms + 60000;
                    if host.tickets.len() >= 128 {
                        return Err("busy".into());
                    }
                    let specs = members
                        .iter()
                        .map(|m| {
                            Ok(MemberSpec {
                                tab_name: m.tab_name.clone(),
                                provider: m.provider.clone(),
                                fingerprint: fingerprint(m)?,
                            })
                        })
                        .collect::<Result<Vec<_>, String>>()?;
                    let batch = host
                        .registry
                        .reserve_batch(
                            &view,
                            ReserveRequest {
                                idempotency_key: key.clone(),
                                fingerprint: digest.clone(),
                                deadline_ms: deadline,
                                members: specs,
                            },
                        )
                        .map_err(failure)?;
                    response["approvalId"] = json!(batch.approval_id);
                    host.tickets
                        .entry(batch.approval_id.clone())
                        .or_insert(Ticket {
                            key,
                            digest,
                            batch,
                            deadline,
                            consumed: false,
                        });
                }
                Action::Cancel {
                    request_id,
                    approval_id,
                } => {
                    let key = key(request_id)?;
                    if !host
                        .tickets
                        .get(approval_id)
                        .is_some_and(|t| t.key == key && !t.consumed)
                    {
                        return Err("stale_context".into());
                    }
                    host.registry
                        .decide_approval(&view, approval_id, ApprovalDecision::Deny)
                        .map_err(failure)?;
                    host.tickets.remove(approval_id);
                }
                Action::Approve {
                    request_id,
                    approval_id,
                    members,
                } => {
                    let key = key(request_id)?;
                    let digest =
                        batch_digest(root, members, &profiles, &session, req.activation_epoch)?;
                    let ticket = host
                        .tickets
                        .get(approval_id)
                        .filter(|t| t.key == key && t.digest == digest)
                        .ok_or("stale_context")?;
                    if !permissions.allows(Permission::Assign)
                        || !permissions.allows(Permission::Approve)
                    {
                        return Err("permission denied".into());
                    }
                    if i == 0 && ticket.consumed {
                        replay = true;
                        return Ok(response);
                    }
                    let batch = ticket.batch.clone();
                    let member = batch.members.get(i).ok_or("missing member")?;
                    let staged =
                        super::worker_tabs::stage(&s.model, &req.space_id, &member.tab_name)?;
                    if staged.root.canonicalize().ok().as_ref() != Some(&staged.root)
                        || !app
                            .state::<workspace::WorkspaceRegistry>()
                            .is_authorized(&staged.root)
                    {
                        return Err("workspace root is no longer authorized".into());
                    }
                    if i == 0 {
                        host.registry
                            .decide_approval(&view, approval_id, ApprovalDecision::Allow)
                            .map_err(failure)?;
                        host.tickets
                            .get_mut(approval_id)
                            .ok_or("stale_context")?
                            .consumed = true;
                    }
                    let start = host
                        .registry
                        .begin_member(&view, &batch.batch_id, &member.member_id, |m| {
                            m.fingerprint == member.fingerprint
                        })
                        .map_err(failure)?;
                    let spawn = crate::modules::pty::worker::spawn_worker(
                        app,
                        staged.tab,
                        staged.leaf,
                        &staged.root,
                        &profiles[i],
                        &members[i].brief,
                    );
                    let outcome = match &spawn {
                        Ok(pty) => SpawnOutcome::Started(SpawnBinding {
                            pane_id: staged.leaf.to_string(),
                            pty_instance_id: pty.to_string(),
                            pty_generation: u64::from(*pty),
                            boot_id: Some(req.boot_id.clone()),
                            provider_session_id: None,
                        }),
                        Err(_) => SpawnOutcome::Failed,
                    };
                    let recorded = host.registry.finish_spawn(
                        &view,
                        &batch.batch_id,
                        &member.member_id,
                        outcome,
                    );
                    let pty = spawn?;
                    let before = view_bytes(&s.model);
                    s.model = staged.model;
                    host.live.insert(
                        start.run_id,
                        Live {
                            space: req.space_id.clone(),
                            tab: staged.tab,
                            pane: staged.leaf,
                            pty,
                            name: member.tab_name.clone(),
                            revision: 1,
                            manual: false,
                            epoch: req.activation_epoch,
                        },
                    );
                    if s.commit_publish(
                        &app.state::<StateStream>(),
                        std::slice::from_ref(&req.space_id),
                        &before,
                    )? {
                        service.changed(s)
                    }
                    recorded.map_err(failure)?;
                    response = host.snapshot(&view);
                }
            }
            Ok(response)
        })?;
        if replay {
            break;
        }
    }
    Ok(result)
}
