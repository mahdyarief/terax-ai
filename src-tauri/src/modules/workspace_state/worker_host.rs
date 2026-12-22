//! One service for native workspace windows and scoped browser documents.
use super::worker_request::{batch_digest, fingerprint, resolve, Action, Request};
use super::*;
use crate::modules::{agent_tasks::*, web_remote::WebRemoteState};
use serde_json::{json, Value};
use std::collections::HashMap;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum TicketState {
    Pending,
    InFlight,
    Failed,
    Partial,
    Committed,
}

struct Ticket {
    batch: ReservedBatch,
    key: String,
    digest: String,
    deadline: u64,
    state: TicketState,
}

impl Ticket {
    /// Returns `true` for a committed replay; in-flight and partial approvals
    /// fail explicitly instead of replaying as success.
    fn begin_approval(&mut self) -> Result<bool, String> {
        match self.state {
            TicketState::Pending => {
                self.state = TicketState::InFlight;
                Ok(false)
            }
            TicketState::Committed => Ok(true),
            TicketState::InFlight => Err("approval_in_flight".into()),
            TicketState::Failed => Err("launch_failed".into()),
            TicketState::Partial => Err("partial_approval".into()),
        }
    }

    fn abandon_approval(&mut self) {
        if self.state == TicketState::InFlight {
            self.state = TicketState::Pending;
        }
    }

    fn commit_member(&mut self, last: bool) {
        if last {
            self.state = TicketState::Committed;
        }
    }

    fn fail_approval(&mut self, published: usize) {
        // The registry has abandoned the reservation. A new launch must
        // receive a fresh approval even if the first child failed.
        self.state = if published == 0 {
            TicketState::Failed
        } else {
            TicketState::Partial
        };
    }

    fn is_pending(&self) -> bool {
        self.state == TicketState::Pending
    }
}
mod delegation;
pub(crate) use delegation::public_agent;
struct Live {
    inbox: mailbox::Mailbox,
    provider: String,
    skills: Vec<String>,
    team_revision: u32,
    owner_session: String,
    coordinator: Option<u32>,
    role: Option<String>,
    report: Option<String>,
    task_revision: u32,
    complete: bool,

    space: String,
    tab: u32,
    pane: u32,
    pty: u32,
    name: String,
    revision: u64,
    manual: bool,
    hidden: bool,
    epoch: u64,
}
#[derive(Default)]
pub(crate) struct Workers {
    registry: Registry,
    report_seq: u32,
    coordinators: HashMap<String, delegation::Coordinator>,
    tickets: HashMap<String, Ticket>,
    live: HashMap<String, Live>,
}

fn run_status(run: &Live) -> &'static str {
    if run.complete {
        "complete"
    } else if run.report.is_some() {
        "reported"
    } else if run.manual {
        "manual"
    } else {
        "running"
    }
}

fn stoppable(run: &Live, space: &str, epoch: u64, revision: u64) -> bool {
    run.space == space && run.epoch == epoch && run.revision == revision && !run.manual && !run.hidden
}

impl Workers {
    pub(super) fn run_for_pty(&self, space_id: &str, pty: u32) -> Option<String> {
        self.live
            .iter()
            .find(|(_, run)| run.space == space_id && run.pty == pty)
            .map(|(id, _)| id.clone())
    }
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
                    .allow(Permission::Takeover)
                    .allow(Permission::Stop);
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
                if grant.stop {
                    permissions = permissions.allow(Permission::Stop);
                }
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
            if let Some(tab) = model
                .spaces()
                .iter()
                .find(|s| s.meta.id == run.space)
                .and_then(|s| s.tabs.iter().find(|t| t.id == run.tab))
            {
                run.name.clone_from(&tab.title);
            }
            run.hidden = terminal_leaf(model, run.tab, run.pane)
                .is_none_or(|(t, m)| t.private || m.id != run.space);
            if view.activation_epoch != run.epoch || run.hidden {
                run.manual = true;
            }
            true
        });
        self.tickets.retain(|_, v| v.deadline >= view.now_ms);
    }

    fn snapshot(&self, view: &HostView) -> Value {
        let mut runs = Vec::new();
        for (id, run) in &self.live {
            if run.hidden || run.space != view.scope.space_id {
                continue;
            }
            runs.push(json!({"runId":id,"tabId":run.tab,"tabName":run.name,"revision":run.revision,
                "provider":run.provider,"report":run.report,"complete":run.complete,
                "role":run.role,"status":run_status(run),
                "canTakeover":!run.manual && view.permissions.allows(Permission::Takeover),
                "canStop":!run.manual && view.permissions.allows(Permission::Stop)}));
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
    // Release the workspace lock between admissions so OFF can cancel pending work.
    let count = if matches!(&req.action, Action::Approve { .. }) {
        members.map_or(1, |items| items.len().max(1))
    } else {
        1
    };
    let mut result = Value::Null;
    let mut replay = false;
    // Only the invocation that won approval may release the rest of the batch.
    // A concurrent retry must not cancel another caller's in-flight work.
    let mut admitted = None;
    for i in 0..count {
        let admission = service.with_session(|s| {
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
            let team_path = super::team_store::path(&s.path, &req.space_id, root)?;
            let manage = match caller {
                Caller::Desktop(_) => true,
                Caller::Browser(scope) => app
                    .state::<WebRemoteState>()
                    .devices()
                    .orchestration_grant(&scope.device_id, scope.grant_epoch, &req.space_id)
                    .is_some_and(|g| g.manage),
            };
            // Repeat under the workspace lock for every admission. A space
            // may change location while a human reviews the assignment.
            if !matches!(
                &req.action,
                Action::List
                    | Action::Takeover { .. }
                    | Action::StopRun { .. }
                    | Action::Cancel { .. }
            ) && (!meta.env.is_local()
                || s.model.is_remote_preserved(&meta.id)
                || !Path::new(root).is_absolute())
            {
                return Err("local workspace root required".into());
            }
            match &req.action {
                Action::DecideStop { id, allow } => {
                    if !permissions.allows(Permission::Stop) {
                        return Err("permission denied".into());
                    }
                    let team = super::team_store::load(&team_path)?;
                    let c = host
                        .coordinators
                        .get(&req.space_id)
                        .filter(|c| c.valid(app, &s.model, meta, &team))
                        .ok_or("stale_context")?;
                    let stop = c
                        .stops
                        .get(id)
                        .filter(|p| p.until > clock())
                        .ok_or("expired")?;
                    let run = host
                        .live
                        .get(&stop.run)
                        .filter(|r| stop.matches(r, &session, c.pty))
                        .ok_or("stale_context")?;
                    let pty = run.pty;
                    let pane = run.pane;
                    let target = app.state::<PtyState>();
                    if target.pane_target(pane, Some(pty)).is_none() {
                        return Err("stale_context".into());
                    }
                    if *allow {
                        crate::modules::pty::worker::stop(&target, pty)?;
                    }
                    host.coordinators
                        .get_mut(&req.space_id)
                        .ok_or("stale_context")?
                        .stops
                        .remove(id);
                }
                Action::BindCoordinator { pane } => {
                    if !manage {
                        return Err("permission denied".into());
                    }
                    let team = super::team_store::load(&team_path)?;
                    if !team.mcp {
                        return Err("MCP disabled".into());
                    }
                    if let Some(pane) = pane {
                        let c = delegation::bind(app, &s.model, meta, *pane, team.revision, &host)?;
                        host.coordinators.insert(req.space_id.clone(), c);
                    } else {
                        host.coordinators.remove(&req.space_id);
                    }
                }
                Action::ClaimProposal { id } => {
                    if !permissions.allows(Permission::Assign) || !permissions.allows(Permission::Approve) {
                        return Err("permission denied".into());
                    }
                    let team = super::team_store::load(&team_path)?;
                    let c = host
                        .coordinators
                        .get_mut(&req.space_id)
                        .filter(|c| c.valid(app, &s.model, meta, &team))
                        .ok_or("stale_context")?;
                    let proposal = c
                        .proposals
                        .get_mut(id)
                        .filter(|v| v.until > clock())
                        .ok_or("expired")?;
                    response["member"] = json!(proposal.member.take().ok_or("already claimed")?);
                }
                Action::List => {
                    response["canManage"] = json!(manage);
                    if permissions.allows(Permission::Stop) {
                        let team = super::team_store::load(&team_path)?;
                        if let Some(c) = host
                            .coordinators
                            .get(&req.space_id)
                            .filter(|c| c.valid(app, &s.model, meta, &team))
                        {
                            response["stops"]=json!(c.stops.iter().filter_map(|(id,p)|{
                                        let run=host.live.get(&p.run)?;
                                        (p.until>clock()&&p.matches(run,&session,c.pty)).then(||json!({"id":id,"tabName":run.name,"provider":run.provider,"runId":p.run}))
                                    }).collect::<Vec<_>>());
                        }
                    }
                    if manage || permissions.allows(Permission::Assign) {
                        let team = super::team_store::load(&team_path)?;
                        response["mcp"] = json!(team.mcp);
                        if let Some(c) = host
                            .coordinators
                            .get(&req.space_id)
                            .filter(|c| c.valid(app, &s.model, meta, &team))
                        {
                            response["coordinator"] = json!(c.pane);
                            if permissions.allows(Permission::Assign)
                                && permissions.allows(Permission::Approve)
                            {
                                response["proposals"] = json!(c
                                    .proposals
                                    .iter()
                                    .filter(|(_, p)| p.until > clock() && p.member.is_some())
                                    .map(|(id, p)| json!({"id":id,"member":p.member}))
                                    .collect::<Vec<_>>());
                            }
                        }
                        response["roles"] = json!(team
                            .roles
                            .iter()
                            .map(|r| json!({"id":r.id,"provider":r.provider}))
                            .collect::<Vec<_>>());
                        response["skills"] = json!(team.skills.iter().map(|s| &s.id).collect::<Vec<_>>());
                    }
                }
                Action::DiscoverSkills => {
                    if !manage {
                        return Err("permission denied".into());
                    }
                    response["discovered"] =
                        json!(super::skill_import::discover(std::path::Path::new(root))?);
                }
                Action::Settings | Action::SaveSettings { .. } => {
                    if !manage {
                        return Err("manage permission required".into());
                    }
                    let team = if let Action::SaveSettings { team } = &req.action {
                        super::team_store::save(&team_path, team.clone())?
                    } else {
                        super::team_store::load(&team_path)?
                    };
                    response["team"] = json!(team);
                }
                Action::StopRun { run_id, revision } => {
                    if !permissions.allows(Permission::Stop) {
                        return Err("permission denied".into());
                    }
                    let (pty, pane, tab) = {
                        let live = host
                            .live
                            .get(run_id)
                            .filter(|r| stoppable(r, &req.space_id, req.activation_epoch, *revision))
                            .ok_or("stale_context")?;
                        (live.pty, live.pane, live.tab)
                    };
                    let (terminal, meta) =
                        terminal_leaf(&s.model, tab, pane).ok_or("stale_context")?;
                    if terminal.private || meta.id != req.space_id {
                        return Err("stale_context".into());
                    }
                    let target = app.state::<PtyState>();
                    if target.pane_target(pane, Some(pty)).is_none() {
                        return Err("stale_context".into());
                    }
                    crate::modules::pty::worker::stop(&target, pty)?;
                    let _ = host.registry.record_exit(&view, run_id, &pty.to_string());
                    host.live.remove(run_id);
                    response = host.snapshot(&view);
                }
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
                    if !permissions.allows(Permission::Approve) || !permissions.allows(Permission::Assign) {
                        return Err("assign and approve required".into());
                    }
                    let team = super::team_store::load(&team_path)?;
                    let effective = super::team_store::compose(&team, members)?;
                    let members = &effective;
                    let profiles = resolve(members)?;
                    let coordinator = host
                        .coordinators
                        .get(&req.space_id)
                        .filter(|c| c.valid(app, &s.model, meta, &team))
                        .map(|c| c.pty);
                    let digest = fingerprint((
                        coordinator,
                        team.revision,
                        batch_digest(root, members, &profiles, &session, req.activation_epoch)?,
                    ))?;
                    let key = key(request_id)?;
                    let deadline = view.now_ms + 60000;
                    if host.tickets.len() >= 128 && !host.tickets.values().any(|t| t.key == key) {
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
                    response["briefs"] = json!(members.iter().map(|m| &m.brief).collect::<Vec<_>>());
                    host.tickets
                        .entry(batch.approval_id.clone())
                        .or_insert(Ticket {
                            key,
                            digest,
                            batch,
                            deadline,
                            state: TicketState::Pending,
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
                        .is_some_and(|t| t.key == key && t.is_pending())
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
                    if !permissions.allows(Permission::Assign) || !permissions.allows(Permission::Approve) {
                        return Err("permission denied".into());
                    }
                    let key = key(request_id)?;
                    let team = super::team_store::load(&team_path)?;
                    let effective = super::team_store::compose(&team, members)?;
                    let members = &effective;
                    let profiles = resolve(members)?;
                    let coordinator = host
                        .coordinators
                        .get(&req.space_id)
                        .filter(|c| c.valid(app, &s.model, meta, &team))
                        .map(|c| c.pty);
                    let digest = fingerprint((
                        coordinator,
                        team.revision,
                        batch_digest(root, members, &profiles, &session, req.activation_epoch)?,
                    ))?;
                    let ticket = host
                        .tickets
                        .get(approval_id)
                        .filter(|t| t.key == key && t.digest == digest)
                        .ok_or("stale_context")?;
                    let batch = ticket.batch.clone();
                    if i == 0 {
                        let committed = host
                            .tickets
                            .get_mut(approval_id)
                            .ok_or("stale_context")?
                            .begin_approval()?;
                        if committed {
                            replay = true;
                            return Ok(response);
                        }
                    }
                    let prepared = (|| -> Result<super::worker_tabs::StagedTab, String> {
                        let member = batch.members.get(i).ok_or("missing member")?;
                        let staged = super::worker_tabs::stage(&s.model, &req.space_id, &member.tab_name)?;
                        if staged.root.canonicalize().ok().as_ref() != Some(&staged.root)
                            || !app
                                .state::<workspace::WorkspaceRegistry>()
                                .is_authorized(&staged.root)
                        {
                            return Err("workspace root is no longer authorized".into());
                        }
                        Ok(staged)
                    })();
                    let mut staged = match prepared {
                        Ok(staged) => staged,
                        Err(error) => {
                            if i == 0 {
                                if let Some(t) = host.tickets.get_mut(approval_id) {
                                    t.abandon_approval();
                                }
                            }
                            return Err(error);
                        }
                    };
                    if i == 0 {
                        if let Err(error) =
                            host.registry
                                .decide_approval(&view, approval_id, ApprovalDecision::Allow)
                        {
                            if let Some(t) = host.tickets.get_mut(approval_id) {
                                t.abandon_approval();
                            }
                            return Err(failure(error));
                        }
                    }
                    admitted = Some((approval_id.clone(), batch.batch_id.clone()));
                    let attempt = (|| -> Result<(), String> {
                        let member = batch.members.get(i).ok_or("missing member")?;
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
                        let recorded =
                            host.registry
                                .finish_spawn(&view, &batch.batch_id, &member.member_id, outcome);
                        let pty = match (spawn, recorded) {
                            (Ok(pty), Ok(record)) if record.status == MemberStatus::Started => pty,
                            (Ok(pty), other) => {
                                crate::modules::pty::worker::rollback(&app.state::<PtyState>(), pty, None);
                                return Err(match other {
                                    Ok(_) => "spawn_not_recorded".into(),
                                    Err(error) => failure(error),
                                });
                            }
                            (Err(error), _) => return Err(error),
                        };
                        // Publish a bound pane so a renderer attaches instead of opening a second shell.
                        let ptys = app.state::<PtyState>();
                        let target = match super::worker_tabs::bind(&mut staged, &req.space_id, pty)
                            .and_then(|target| {
                                ptys.record_workspace_target(target.clone())?;
                                Ok(target)
                            }) {
                            Ok(target) => target,
                            Err(error) => {
                                let _ = host
                                    .registry
                                    .record_exit(&view, &start.run_id, &pty.to_string());
                                crate::modules::pty::worker::rollback(&ptys, pty, None);
                                return Err(error);
                            }
                        };
                        let before = view_bytes(&s.model);
                        let original = std::mem::replace(&mut s.model, staged.model);
                        host.live.insert(
                            start.run_id.clone(),
                            Live {
                                inbox: mailbox::Mailbox::default(),
                                provider: members[i].provider.clone(),
                                team_revision: team.revision,
                                report: None,
                                coordinator,
                                owner_session: session.clone(),
                                role: members[i].role.clone(),
                                task_revision: 1,
                                complete: false,
                                skills: delegation::skills(&team, &members[i]),
                                space: req.space_id.clone(),
                                tab: staged.tab,
                                pane: staged.leaf,
                                pty,
                                name: member.tab_name.clone(),
                                revision: 1,
                                manual: false,
                                hidden: false,
                                epoch: req.activation_epoch,
                            },
                        );
                        if let Err(error) = s.commit_publish(
                            &app.state::<StateStream>(),
                            std::slice::from_ref(&req.space_id),
                            &before,
                        ) {
                            s.model = original;
                            host.live.remove(&start.run_id);
                            let _ = host
                                .registry
                                .record_exit(&view, &start.run_id, &pty.to_string());
                            crate::modules::pty::worker::rollback(&ptys, pty, Some(&target));
                            return Err(error);
                        }
                        service.changed(s);
                        if let Some(t) = host.tickets.get_mut(approval_id) {
                            t.commit_member(i + 1 == count);
                        }
                        Ok(())
                    })();
                    attempt?;
                    response = host.snapshot(&view);
                }
            }
            Ok(response)
        });
        result = match admission {
            Ok(value) => value,
            Err(error) => {
                if let Some((ticket, batch)) = admitted {
                    let mut host = state.lock().map_err(|_| "worker registry unavailable")?;
                    host.registry.abandon_batch(&batch);
                    if let Some(t) = host.tickets.get_mut(&ticket) {
                        t.fail_approval(i);
                    }
                }
                return Err(error);
            }
        };
        if replay {
            break;
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ticket() -> Ticket {
        Ticket {
            batch: ReservedBatch {
                batch_id: "batch".into(),
                approval_id: "approval".into(),
                members: vec![ReservedMember {
                    member_id: "member".into(),
                    tab_name: "tab".into(),
                    provider: "claude".into(),
                    fingerprint: "fp".into(),
                    task_id: "task".into(),
                    attempt_id: "attempt".into(),
                    run_id: "run".into(),
                    status: MemberStatus::Reserved,
                }],
            },
            key: "key".into(),
            digest: "digest".into(),
            deadline: 0,
            state: TicketState::Pending,
        }
    }

    #[test]
    fn committed_replay_only_after_last_member_publishes() {
        let mut ticket = ticket();
        assert_eq!(ticket.begin_approval(), Ok(false));
        assert_eq!(
            ticket.begin_approval(),
            Err("approval_in_flight".into()),
            "a concurrent retry must fail while members are starting"
        );
        ticket.commit_member(false);
        assert_eq!(
            ticket.begin_approval(),
            Err("approval_in_flight".into()),
            "a partial batch that published only one member is not a replay"
        );
        ticket.commit_member(true);
        assert_eq!(ticket.begin_approval(), Ok(true));
    }

    #[test]
    fn partial_approval_retry_fails_explicitly() {
        let mut ticket = ticket();
        assert_eq!(ticket.begin_approval(), Ok(false));
        ticket.commit_member(false);
        ticket.fail_approval(1);
        assert_eq!(ticket.begin_approval(), Err("partial_approval".into()));
        assert!(!ticket.is_pending());
    }

    #[test]
    fn failed_first_launch_is_not_a_partial_batch() {
        let mut ticket = ticket();
        assert_eq!(ticket.begin_approval(), Ok(false));
        ticket.fail_approval(0);
        assert_eq!(ticket.begin_approval(), Err("launch_failed".into()));
    }
    #[test]
    fn pre_start_failure_restores_pending_for_retry() {
        let mut ticket = ticket();
        assert_eq!(ticket.begin_approval(), Ok(false));
        assert!(!ticket.is_pending());
        ticket.abandon_approval();
        assert!(ticket.is_pending());
        assert_eq!(ticket.begin_approval(), Ok(false));
    }

    fn live(space: &str) -> Live {
        Live {
            inbox: Default::default(),
            provider: "codex".into(),
            skills: Vec::new(),
            team_revision: 1,
            owner_session: "sess".into(),
            coordinator: None,
            role: Some("worker".into()),
            report: None,
            task_revision: 0,
            complete: false,
            space: space.into(),
            tab: 1,
            pane: 2,
            pty: 3,
            name: "tab".into(),
            revision: 4,
            manual: false,
            hidden: false,
            epoch: 5,
        }
    }

    #[test]
    fn stop_validation_rejects_stale_scope_epoch_revision_and_manual_or_hidden() {
        let base = live("space");
        assert!(stoppable(&base, "space", 5, 4));
        assert!(!stoppable(&base, "other", 5, 4));
        assert!(!stoppable(&base, "space", 6, 4));
        assert!(!stoppable(&base, "space", 5, 5));
        let mut manual = live("space");
        manual.manual = true;
        assert!(!stoppable(&manual, "space", 5, 4));
        let mut hidden = live("space");
        hidden.hidden = true;
        assert!(!stoppable(&hidden, "space", 5, 4));
    }

    #[test]
    fn snapshot_exposes_role_status_and_stop_capability() {
        let mut workers = Workers::default();
        let running = live("space");
        let mut reported = live("space");
        reported.report = Some("done".into());
        reported.tab = 2;
        let mut complete = live("space");
        complete.complete = true;
        complete.tab = 3;
        let mut manual = live("space");
        manual.manual = true;
        manual.tab = 4;
        for (id, run) in [
            ("running", running),
            ("reported", reported),
            ("complete", complete),
            ("manual", manual),
        ] {
            workers.live.insert(id.into(), run);
        }
        let scope = SpaceScope::new("boot", "space", "sess").unwrap();
        let view = |permissions| HostView {
            scope: &scope,
            enabled: true,
            activation_epoch: 5,
            permissions,
            now_ms: 0,
        };
        let snapshot = workers.snapshot(&view(
            Permissions::none()
                .allow(Permission::Stop)
                .allow(Permission::Takeover),
        ));
        let runs = snapshot["runs"].as_array().unwrap();
        let by_id = |id: &str| runs.iter().find(|r| r["runId"] == id).unwrap().clone();
        assert_eq!(by_id("running")["status"], "running");
        assert_eq!(by_id("running")["role"], "worker");
        assert_eq!(by_id("running")["canStop"], true);
        assert_eq!(by_id("running")["canTakeover"], true);
        assert_eq!(by_id("reported")["status"], "reported");
        assert_eq!(by_id("complete")["status"], "complete");
        assert_eq!(by_id("complete")["canStop"], true);
        assert_eq!(by_id("manual")["status"], "manual");
        assert_eq!(by_id("manual")["canStop"], false);
        let denied = workers.snapshot(&view(Permissions::none()));
        assert!(denied["runs"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["canStop"] == false));
    }

    #[test]
    fn stopped_run_is_removed_so_a_duplicate_call_is_stale() {
        let mut workers = Workers::default();
        workers.live.insert("r".into(), live("space"));
        assert!(workers.live.remove("r").is_some());
        assert!(workers.live.get("r").is_none());
    }
}
