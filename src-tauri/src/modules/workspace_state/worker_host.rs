//! One service for native workspace windows and scoped browser documents.
use super::worker_request::{fingerprint, review, Action, Request, Review, ReviewScope};
use super::worker_roles::{Approval, Team};
use super::*;
use crate::modules::{agent_tasks::*, web_remote::WebRemoteState};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Component;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum TicketState {
    Pending,
    InFlight,
    Failed,
    Partial,
    Committed,
}

struct Ticket {
    space: String,
    /// The window or device that reviews, also after a page reload.
    owner: String,
    batch: ReservedBatch,
    key: String,
    digest: String,
    deadline: u64,
    state: TicketState,
    /// The sessions it was reviewed with. Its own start uses them up, so a
    /// later member or a repeated approval cannot look them up again.
    resumes: Vec<Option<String>>,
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

    /// The approval must name the same request and the same reviewed content:
    /// brief, model, resolved command, team settings, root and session.
    fn check_review(&self, key: &str, digest: &str) -> Result<(), String> {
        if self.key == key && self.digest == digest {
            Ok(())
        } else {
            Err("stale_context".into())
        }
    }

    fn is_pending(&self) -> bool {
        self.state == TicketState::Pending
    }
}
mod allow;
mod continuation;
mod coordinator;
mod delegation;
mod panel_topic;
mod tasks;
pub(crate) use continuation::session_seen;
pub(crate) use delegation::public_agent;
struct Live {
    inbox: mailbox::Mailbox,
    provider: String,
    model: Option<String>,
    title: String,
    started_at: u64,
    updated_at: u64,
    skills: Vec<String>,
    owner_session: String,
    coordinator: Option<u32>,
    role: Option<String>,
    report: Option<String>,
    /// "question" or "failed"; a progress report clears it.
    report_state: Option<String>,
    /// The result file of the latest report, only ever passed on as a path.
    artifact: Option<mailbox::ResultRef>,
    /// The brief of a manual agent until the person has handled it. Terax
    /// shows it and never types it into the terminal.
    paste: Option<String>,
    task_revision: u32,
    complete: bool,
    talk: continuation::Talk,
    /// This run continued an earlier worker's conversation.
    continued: bool,

    space: String,
    tab: u32,
    pane: u32,
    pty: u32,
    name: String,
    revision: u64,
    manual: bool,
    hidden: bool,
    epoch: u64,
    /// The session allowance that started this run without a click.
    allow_id: Option<u64>,
}
impl Live {
    /// A report proves the worker has its task, so the paste is over.
    #[cfg(test)]
    fn set_report(&mut self, message: &str, artifact: Option<mailbox::ResultRef>) {
        self.set_report_state(message, artifact, None);
    }
    fn set_report_state(
        &mut self,
        message: &str,
        artifact: Option<mailbox::ResultRef>,
        state: Option<&str>,
    ) {
        self.report = Some(message.to_owned());
        self.artifact = artifact;
        self.paste = None;
        self.report_state = state
            .filter(|s| matches!(*s, "question" | "failed"))
            .map(str::to_owned);
        self.updated_at = clock();
    }
    /// Follow the bound tab by id; a rename or move never rebinds the run.
    fn follow_tab(&mut self, model: &Workspace, epoch: u64) {
        if let Some(tab) = model
            .spaces()
            .iter()
            .find(|s| s.meta.id == self.space)
            .and_then(|s| s.tabs.iter().find(|t| t.id == self.tab))
        {
            self.name.clone_from(&tab.title);
        }
        self.hidden = terminal_leaf(model, self.tab, self.pane)
            .is_none_or(|(t, m)| t.private || m.id != self.space);
        if epoch != self.epoch || self.hidden {
            self.manual = true;
        }
    }
}
/// Bounded recent coordinator starts; the oldest answer is dropped first.
#[derive(Default)]
pub(crate) struct Starts {
    order: std::collections::VecDeque<String>,
    entries: HashMap<String, (String, u32)>,
}

impl Starts {
    const MAX: usize = 128;
    pub(super) fn get(&self, key: &str) -> Option<&(String, u32)> {
        self.entries.get(key)
    }
    #[cfg(test)]
    pub(super) fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
    #[cfg(test)]
    pub(super) fn len(&self) -> usize {
        self.entries.len()
    }
    pub(super) fn insert(&mut self, key: String, value: (String, u32)) {
        if !self.entries.contains_key(&key) {
            while self.entries.len() >= Self::MAX {
                let Some(old) = self.order.pop_front() else {
                    break;
                };
                self.entries.remove(&old);
            }
            self.order.push_back(key.clone());
        }
        self.entries.insert(key, value);
    }
}

#[derive(Default)]
pub(crate) struct Workers {
    registry: Registry,
    tasks: tasks::Tasks,
    report_seq: u32,
    coordinators: HashMap<String, delegation::Coordinator>,
    /// request key -> (payload fingerprint, tabId) for idempotent starts.
    coordinator_starts: Starts,
    tickets: HashMap<String, Ticket>,
    live: HashMap<String, Live>,
    /// Oldest first; only for follow-ups to a worker that has exited.
    exited: Vec<continuation::Past>,
    panels: HashMap<String, panel_topic::Panel>,
    /// When the panel topic wakes up to drop an expired decision.
    wake: Option<u64>,
    watching: bool,
    allow_seq: u64,
    auto_seq: u64,
}

fn run_status(run: &Live) -> &'static str {
    if run.complete {
        "complete"
    } else if run.report_state.as_deref() == Some("question") {
        "question"
    } else if run.report_state.as_deref() == Some("failed") {
        "failed"
    } else if run.report.is_some() {
        "reported"
    } else if run.manual {
        "manual"
    } else if run.paste.is_some() {
        "waiting_paste"
    } else {
        "running"
    }
}

/// The word a caller and the panel get for how a run starts.
fn conversation(continues: bool) -> &'static str {
    if continues {
        "continues"
    } else {
        "new"
    }
}

fn stoppable(run: &Live, space: &str, epoch: u64, revision: u64) -> bool {
    run.space == space && run.epoch == epoch && run.revision == revision && !run.manual && !run.hidden
}

/// Resolve `artifact` under the trusted `root`. Rejects `..`, absolute paths and
/// symlink escapes, and requires a regular file.
fn confine_to_root(root: &str, artifact: &str) -> Result<(String, String), String> {
    let base = dunce::canonicalize(root).map_err(|_| "not_found")?;
    let relative = Path::new(artifact);
    if !relative.components().all(|x| matches!(x, Component::Normal(_))) {
        return Err("permission_denied".into());
    }
    let target = dunce::canonicalize(base.join(relative)).map_err(|_| "not_found")?;
    if !target.starts_with(&base) || !target.is_file() {
        return Err("permission_denied".into());
    }
    let base = base.to_str().ok_or("not_found")?.to_owned();
    Ok((base, artifact.to_owned()))
}

/// A reported result authorizes opening only when its recorded root still
/// canonicalizes to the worker's current root and the path matches exactly.
fn artifact_authorized<'a>(
    mut results: impl Iterator<Item = &'a mailbox::ResultRef>,
    base: &str,
    artifact: &str,
) -> bool {
    results.any(|r| {
        dunce::canonicalize(&r.root).is_ok_and(|sent| sent.to_str() == Some(base))
            && r.path.as_deref() == Some(artifact)
    })
}

fn resolve_in_root(root: &str, artifact: &str) -> Result<String, String> {
    let (base, relative) = confine_to_root(root, artifact)?;
    Path::new(&base)
        .join(relative)
        .to_str()
        .map(str::to_owned)
        .ok_or_else(|| "not_found".into())
}

/// The largest file a report may refer to; the editor reads no larger one.
const MAX_RESULT_BYTES: u64 = 10 * 1024 * 1024;

fn result_file(root: &str, artifact: &str) -> Result<mailbox::ResultRef, String> {
    let target = resolve_in_root(root, artifact)?;
    if std::fs::metadata(target).map_err(|_| "not_found")?.len() > MAX_RESULT_BYTES {
        return Err("too_large".into());
    }
    let (root, path) = confine_to_root(root, artifact)?;
    Ok(mailbox::ResultRef { root, path: Some(path) })
}

fn visible_leaf(
    app: &AppHandle,
    model: &Workspace,
    space: &str,
    tab: u32,
    pane: u32,
    pty: u32,
) -> Result<(), String> {
    let leaf = terminal_leaf(model, tab, pane).ok_or("stale_context")?;
    if leaf.0.private || leaf.1.id != space {
        return Err("stale_context".into());
    }
    match app.state::<PtyState>().pane_target(pane, Some(pty)) {
        Some(_) => Ok(()),
        None => Err("stale_context".into()),
    }
}

impl Workers {
    /// Frees the slots of undecided reviews in `space` that match `which`.
    fn void_reviews(&mut self, space: &str, which: impl Fn(&Ticket) -> bool) {
        let Self { tickets, registry, .. } = self;
        tickets.retain(|_, t| {
            let void = t.space == space && t.is_pending() && which(t);
            if void {
                registry.abandon_batch(&t.batch.batch_id);
            }
            !void
        });
    }

    fn missing_review(&self, approval_id: &str) -> String {
        if self.registry.approval_expired(approval_id) {
            "This review expired after 10 minutes. Choose Edit draft and review it again.".into()
        } else {
            "stale_context".into()
        }
    }

    /// Reservations made under the older settings are void; free their slots.
    /// An approval that is already starting fails on the digest instead.
    fn settings_saved(&mut self, space: &str, mcp: bool) {
        self.void_reviews(space, |_| true);
        if !mcp {
            self.coordinators.remove(space);
        } else if let Some(c) = self.coordinators.get_mut(space) {
            if let Some(allow) = c.allow.take() {
                allow::log_allow_end(space, allow.id, "settings_changed");
            }
            c.cancel_proposals();
        }
    }

    /// Drops an allowance that no longer fits this Space, settings or caller.
    fn prune_allow(
        &mut self,
        app: &AppHandle,
        meta: &SpaceMeta,
        team: &Team,
        settings: &terax_state::settings::Settings,
        root: &str,
        space: &str,
    ) {
        let Some(c) = self.coordinators.get_mut(space) else {
            return;
        };
        let ended = match c.allow.as_ref() {
            Some(allow) => allow
                .validate(app, meta, team, settings, root)
                .err()
                .map(|reason| (allow.id, reason)),
            None => None,
        };
        if let Some((id, reason)) = ended {
            c.allow = None;
            allow::log_allow_end(space, id, &reason);
        }
    }

    pub(super) fn clear_tasks(&mut self, space: &str, permissions: Permissions) -> Result<(), String> {
        if !permissions.allows(Permission::Assign) {
            return Err("permission denied".into());
        }
        self.tasks.clear(space);
        Ok(())
    }

    pub(super) fn run_for_pty(&self, space_id: &str, pty: u32) -> Option<String> {
        self.live
            .iter()
            .find(|(_, run)| run.space == space_id && run.pty == pty)
            .map(|(id, _)| id.clone())
            // Its last tokens may be read only after it has exited.
            .or_else(|| {
                let past = self.exited.iter().find(|p| p.space == space_id && p.pty == pty)?;
                Some(past.run.clone())
            })
    }
}
pub(crate) enum Caller {
    Desktop(String),
    Browser(AccessScope),
}
impl Caller {
    /// The authority of the host, with its own session, not of a stored device.
    pub(super) fn host(meta: &SpaceMeta) -> Caller {
        Caller::Desktop(format!("host:{}", meta.window()))
    }
    pub(super) fn host_session(meta: &SpaceMeta) -> Result<String, String> {
        fingerprint(("host", meta.window()))
    }
    fn context(&self, app: &AppHandle, meta: &SpaceMeta) -> Result<(String, Permissions), String> {
        let mut permissions = Permissions::none();
        let session = match self {
            Caller::Desktop(label) => {
                let host = label.strip_prefix("host:");
                let window = host.unwrap_or(label);
                if meta.window() != window {
                    return Err("wrong workspace window".into());
                }
                permissions = permissions
                    .allow(Permission::Assign)
                    .allow(Permission::Approve)
                    .allow(Permission::Takeover)
                    .allow(Permission::Stop);
                if host.is_some() {
                    Self::host_session(meta)?
                } else {
                    fingerprint(("desktop", label))?
                }
            }
            Caller::Browser(scope) => {
                permissions = browser_rights(
                    &app.state::<WebRemoteState>().devices(),
                    scope,
                    meta,
                )?;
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
/// An automatic start gets its own owner key so it never replaces an open
/// review of a person.
fn ticket_owner(caller: &Caller, override_key: Option<&str>) -> String {
    match override_key {
        Some(owner) => owner.to_owned(),
        None => match caller {
            Caller::Desktop(label) => label.clone(),
            Caller::Browser(scope) => scope.device_id.clone(),
        },
    }
}

pub(super) fn browser_rights(
    devices: &crate::modules::web_remote::devices::DeviceStore,
    scope: &AccessScope,
    meta: &SpaceMeta,
) -> Result<Permissions, String> {
    if !scope.space_ids.contains(&meta.id) {
        return Err("not granted".into());
    }
    let grant = devices
        .orchestration_grant(&scope.device_id, scope.grant_epoch, &meta.id)
        .filter(|g| g.view)
        .ok_or(
            "View permission is missing: this device cannot see the workers here. \
             Allow it in Settings on the computer running Terax.",
        )?;
    let mut permissions = Permissions::none();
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
    Ok(permissions)
}

fn failure(e: RegistryError) -> String {
    e.code().into()
}
fn agent_settings(app: &AppHandle) -> terax_state::settings::Settings {
    app.state::<SettingsStore>().read_settings(Clone::clone)
}
/// Every worker request passes here first, under the workspace lock.
fn check_enabled(meta: &SpaceMeta, activation_epoch: u64) -> Result<(), String> {
    let pref = meta.orchestration.unwrap_or_default();
    if !pref.enabled {
        return Err("orchestration_disabled".into());
    }
    if u64::from(pref.activation_epoch) != activation_epoch {
        return Err("stale_context".into());
    }
    Ok(())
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
        let mut gone = Vec::new();
        for (id, run) in &mut self.live {
            if run.space != view.scope.space_id {
                continue;
            }
            if run.talk.ended() || state.pane_target(run.pane, Some(run.pty)).is_none() {
                let _ = self.registry.record_exit(view, id, &run.pty.to_string());
                gone.push(id.clone());
            } else {
                run.follow_tab(model, view.activation_epoch);
            }
        }
        for id in gone {
            self.retire(&id);
        }
        self.tickets.retain(|_, v| v.deadline >= view.now_ms);
        if let Some(c) = self.coordinators.get_mut(&view.scope.space_id) {
            c.refresh(app, model, view);
        }
        self.forget_exited(&view.scope.space_id, view.activation_epoch);
    }

    /// Decisions that wait in one Space: all of them, or only what the given
    /// session may decide.
    fn waiting(&self, space: &str, viewer: Option<(&str, Permissions)>) -> usize {
        let Some(c) = self.coordinators.get(space).filter(|c| c.live) else {
            return 0;
        };
        let may = |p| viewer.is_none_or(|(_, permissions)| permissions.allows(p));
        let mut count = 0;
        if may(Permission::Assign) && may(Permission::Approve) {
            count += c.open_proposals();
        }
        if may(Permission::Assign) {
            count += self
                .live
                .values()
                .filter(|r| {
                    r.space == space
                        && !r.hidden
                        && r.report_state.as_deref() == Some("question")
                })
                .count();
        }
        if may(Permission::Stop) {
            let decidable = |stop: &&delegation::Stop| {
                self.live.get(&stop.run).is_some_and(|r| {
                    stop.matches(r, viewer.map_or(&r.owner_session, |(session, _)| session), c.pty)
                })
            };
            count += c.stops.values().filter(decidable).count();
        }
        count
    }

    /// Only an explicit takeover can be returned, and only to the coordinator
    /// that owned the run, still bound under the same activation.
    fn returnable(&self, run_id: &str, run: &Live, epoch: u64) -> bool {
        run.manual
            && !run.hidden
            && run.epoch == epoch
            && self.registry.human_controlled(run_id)
            && self
                .coordinators
                .get(&run.space)
                .is_some_and(|c| c.live && run.coordinator == Some(c.pty))
    }

    fn take_over(&mut self, view: &HostView, run_id: &str, revision: u64) -> Result<(), String> {
        let run = self
            .live
            .get_mut(run_id)
            .filter(|r| r.space == view.scope.space_id && !r.manual && r.revision == revision)
            .ok_or("stale_context")?;
        let changed = self.registry.takeover(view, run_id, revision).map_err(failure)?;
        run.manual = true;
        run.talk.lose();
        run.revision = changed.worker_revision;
        run.inbox.withdraw_all();
        Ok(())
    }

    fn return_run(&mut self, view: &HostView, run_id: &str, revision: u64) -> Result<(), String> {
        self.live
            .get(run_id)
            .filter(|r| r.space == view.scope.space_id && r.revision == revision)
            .filter(|r| self.returnable(run_id, r, view.activation_epoch))
            .ok_or("stale_context")?;
        // A completion the coordinator prepared before the takeover is stale too.
        let seq = self.report_seq.checked_add(1).ok_or("revision_overflow")?;
        let revision = self.registry.give_back(view, run_id, revision).map_err(failure)?;
        self.report_seq = seq;
        let run = self.live.get_mut(run_id).ok_or("stale_context")?;
        run.manual = false;
        run.revision = revision;
        run.task_revision = seq;
        Ok(())
    }

    fn snapshot(&self, view: &HostView) -> Value {
        let mut runs = Vec::new();
        for (id, run) in &self.live {
            if run.hidden || run.space != view.scope.space_id {
                continue;
            }
            let child = run.coordinator.is_some()
                && self.coordinators.get(&run.space).is_some_and(|c| {
                    c.live && Some(c.pty) == run.coordinator
                });
            let mut row = json!({"runId":id,"tabId":run.tab,"tabName":run.name,"revision":run.revision,
                "title":run.title,"startedAt":run.started_at,"updatedAt":run.updated_at,
                "provider":run.provider,"report":run.report,"complete":run.complete,
                "role":run.role,"status":run_status(run),"child":child,
                "canTakeover":!run.manual && view.permissions.allows(Permission::Takeover),
                "canReturn":view.permissions.allows(Permission::Takeover)
                    && self.returnable(id, run, view.activation_epoch),
                "canStop":!run.manual && view.permissions.allows(Permission::Stop),
                "canSend":!run.manual && !run.complete && view.permissions.allows(Permission::Assign),
                "messages":run.inbox.list(id).map(|m| m.into_iter().map(|e| json!({"sender":e.sender,
                    "text":e.text,"artifact":e.result.and_then(|r|r.path)})).collect::<Vec<_>>())
                    .unwrap_or_default()});
            if let Some(model) = &run.model {
                row["model"] = json!(model);
            }
            if let Some(result) = &run.artifact {
                row["artifact"] = json!(result.path);
            }
            // The brief can hold team instructions; only who may assign reads it.
            if let Some(brief) = run.paste.as_ref().filter(|_| {
                run_status(run) == "waiting_paste" && view.permissions.allows(Permission::Assign)
            }) {
                row["brief"] = json!(brief);
            }
            runs.push(row);
        }
        runs.sort_by_key(|r| r["tabId"].as_u64());
        let finished: Vec<_> = self
            .tasks
            .finished(&view.scope.space_id)
            .iter()
            .map(tasks::Task::json)
            .collect();
        json!({"runs":runs,"finished":finished,"canClear":view.permissions.allows(Permission::Assign)})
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
    fs::blocking(move || {
        // The first login capture can take seconds: do it before any lock.
        if captures_login_path(&req.action) {
            crate::modules::lsp::login_path();
        }
        let result = execute(&app, &caller, &req);
        // Also after an error: part of a batch may have started.
        panel_topic::sync(&app, Some(&req.space_id));
        result
    })
    .await
}

fn captures_login_path(action: &Action) -> bool {
    matches!(
        action,
        Action::Reserve { .. } | Action::Approve { .. } | Action::StartCoordinator { .. }
    )
}

fn execute(app: &AppHandle, caller: &Caller, req: &Request) -> Result<Value, String> {
    execute_inner(app, caller, req, None, None)
}

/// Starts one proposal without a click through the existing reserve and approve
/// path, outside the control request and the workers lock.
fn auto_start(
    app: &AppHandle,
    start: delegation::PendingStart,
) -> Result<(), String> {
    let outcome = (|| -> Result<(), String> {
        let reserve = Request {
            space_id: start.space_id.clone(),
            activation_epoch: start.activation_epoch,
            boot_id: start.boot_id.clone(),
            action: Action::Reserve {
                request_id: start.request_id.clone(),
                members: vec![start.member.clone()],
            },
        };
        let reserved =
            execute_inner(app, &start.caller, &reserve, Some(&start.owner_key), None)?;
        let approval_id = reserved["approvalId"]
            .as_str()
            .ok_or("stale_context")?
            .to_owned();
        let approve = Request {
            space_id: start.space_id.clone(),
            activation_epoch: start.activation_epoch,
            boot_id: start.boot_id.clone(),
            action: Action::Approve {
                request_id: start.request_id.clone(),
                approval_id,
                members: vec![start.member.clone()],
            },
        };
        execute_inner(
            app,
            &start.caller,
            &approve,
            Some(&start.owner_key),
            start.allow_id,
        )?;
        allow::log_auto_start(&start.space_id, &start.member.provider, start.allow_id);
        Ok(())
    })();
    let outcome = outcome.map_err(|error| {
        if error == "slot_limit" {
            "limit_reached".to_owned()
        } else {
            error
        }
    });
    if let Err(error) = &outcome {
        let state = app.state::<Mutex<Workers>>();
        let lock = state.lock();
        if let Ok(mut host) = lock {
            if let Some(id) = start.allow_id {
                let ended = host.coordinators.get_mut(&start.space_id).and_then(|c| {
                    if c.allow.as_ref().is_some_and(|a| a.id == id) {
                        c.allow.take()
                    } else {
                        None
                    }
                });
                if let Some(allow) = ended {
                    allow::log_allow_end(&start.space_id, allow.id, "start_failed");
                }
            }
            if let Some(c) = host.coordinators.get_mut(&start.space_id) {
                if start.allow_id.is_none() && error == "limit_reached" {
                    c.proposals.remove(&start.proposal_id);
                } else if let Some(p) = c.proposals.get_mut(&start.proposal_id) {
                    if p.member.is_none() {
                        p.member = Some(start.member.clone());
                    }
                }
            }
        }
    }
    outcome
}

fn execute_inner(
    app: &AppHandle,
    caller: &Caller,
    req: &Request,
    owner_override: Option<&str>,
    allow_id_override: Option<u64>,
) -> Result<Value, String> {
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
    // The old process of the current member while it ends.
    let mut claimed: Option<(u32, crate::modules::pty::worker::Ended)> = None;
    let mut i = 0;
    while i < count {
        let admission = service.with_session(|s| {
            if s.stamp.boot_id.as_str() != req.boot_id {
                return Err("stale_context".into());
            }
            let meta = s
                .model
                .spaces()
                .iter()
                .find(|sp| sp.meta.id == req.space_id)
                .ok_or("unknown space")?
                .meta
                .clone();
            let meta = &meta;
            let (session, permissions) = caller.context(app, meta)?;
            check_enabled(meta, req.activation_epoch)?;
            let scope = SpaceScope::new(&req.boot_id, &req.space_id, &session).map_err(failure)?;
            let view = HostView {
                scope: &scope,
                enabled: true,
                activation_epoch: req.activation_epoch,
                permissions,
                now_ms: clock(),
            };
            let mut host = state.lock().map_err(|_| "worker registry unavailable")?;
            let outcome = (|| -> Result<Value, String> {
            let root = meta.root.as_deref().unwrap_or_default();
            let team_path = super::team_store::path(&s.path, &req.space_id, root)?;
            let tasks_path = super::team_store::tasks_path(&s.path, &req.space_id, root)?;
            host.tasks.ensure(&req.space_id, tasks_path);
            host.registry.observe_control(&view).map_err(failure)?;
            host.refresh(app, &view, &s.model);
            let key = |id: &str| fingerprint((&session, &req.space_id, req.activation_epoch, id));
            let mut response = host.snapshot(&view);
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
                    | Action::Waiting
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
                    let (run_id, pty, pane) = {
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
                        (stop.run.clone(), run.pty, run.pane)
                    };
                    let target = app.state::<PtyState>();
                    if target.pane_target(pane, Some(pty)).is_none() {
                        return Err("stale_context".into());
                    }
                    if *allow {
                        crate::modules::pty::worker::stop(&target, pty)?;
                        let _ = host.registry.record_exit(&view, &run_id, &pty.to_string());
                        host.leave(&run_id, Some("stopped"));
                    }
                    host.coordinators
                        .get_mut(&req.space_id)
                        .ok_or("stale_context")?
                        .stops
                        .remove(id);
                    response = host.snapshot(&view);
                }
                Action::BindCoordinator { pane, enable } => {
                    if !manage {
                        return Err("permission denied".into());
                    }
                    let team = super::team_store::load(&team_path)?;
                    match pane {
                        Some(pane) => {
                            if !team.mcp && !*enable {
                                return Err("MCP disabled".into());
                            }
                            let target = app
                                .state::<PtyState>()
                                .pane_target(*pane, None)
                                .ok_or("no_context")?;
                            let settings = agent_settings(app);
                            let text = coordinator::adopt(coordinator::Adopt {
                                state: s,
                                space_id: &req.space_id,
                                team_path: &team_path,
                                host: &mut host,
                                meta,
                                pane: *pane,
                                target: &target,
                                enable: *enable,
                                settings: &settings,
                            })?;
                            let tab_id = host.coordinators.get(&req.space_id).map(|c| c.tab);
                            response = host.snapshot(&view);
                            if let Some(text) = text {
                                response["startText"] = json!(text);
                                if let Some(tab) = tab_id {
                                    response["tabId"] = json!(tab);
                                }
                            }
                        }
                        None => {
                            if !team.mcp {
                                return Err("MCP disabled".into());
                            }
                            host.coordinators.remove(&req.space_id);
                            response = host.snapshot(&view);
                        }
                    }
                }
                Action::StartCoordinator {
                    request_id,
                    provider,
                    command,
                    resume,
                } => {
                    let settings = agent_settings(app);
                    let registry = app.state::<workspace::WorkspaceRegistry>();
                    let ptys = app.state::<PtyState>();
                    let stream = app.state::<StateStream>();
                    let spawn = |window: &str, tab: u32, leaf: u32, root: &std::path::Path, launch: &crate::modules::agent_adapters::Launch| {
                        crate::modules::pty::worker::spawn_worker(
                            app, window, tab, leaf, root, launch,
                        )
                    };
                    let record_target = |target: &Target| ptys.record_workspace_target(target.clone());
                    let rollback = |pty: u32, target: Option<&Target>| {
                        crate::modules::pty::worker::rollback(&ptys, pty, target);
                    };
                    let pane_present = |pane: u32, pty: u32| {
                        ptys.pane_target(pane, Some(pty)).is_some()
                    };
                    let authorized = |path: &std::path::Path| registry.is_authorized(path);
                    response = coordinator::start_run(coordinator::Start {
                        state: s,
                        service: &service,
                        stream: &stream,
                        meta,
                        space_id: &req.space_id,
                        root,
                        team_path: &team_path,
                        host: &mut host,
                        view: &view,
                        caller_session: &session,
                        settings: &settings,
                        manage,
                        permissions,
                        request_id,
                        provider,
                        command,
                        resume: *resume,
                        deps: coordinator::Deps {
                            spawn: &spawn,
                            record_target: &record_target,
                            rollback: &rollback,
                            pane_present: &pane_present,
                            authorized: &authorized,
                        },
                    })?;
                }
                Action::StopCoordinator { tab_id } => {
                    let ptys = app.state::<PtyState>();
                    let pane_present = |pane: u32, pty: u32| {
                        ptys.pane_target(pane, Some(pty)).is_some()
                    };
                    let stop_pty = |pty: u32| crate::modules::pty::worker::stop(&ptys, pty);
                    coordinator::stop(coordinator::Stops {
                        state: s,
                        space_id: &req.space_id,
                        host: &mut host,
                        tab_id: *tab_id,
                        manage,
                        permissions,
                        pane_present: &pane_present,
                        stop_pty: &stop_pty,
                    })?;
                    response = host.snapshot(&view);
                }
                Action::ClaimProposals { ids } => {
                    if !permissions.allows(Permission::Assign) || !permissions.allows(Permission::Approve) {
                        return Err("permission denied".into());
                    }
                    let team = super::team_store::load(&team_path)?;
                    let c = host
                        .coordinators
                        .get_mut(&req.space_id)
                        .filter(|c| c.valid(app, &s.model, meta, &team))
                        .ok_or("stale_context")?;
                    let settings = agent_settings(app);
                    response["members"] = json!(c
                        .claim(ids, &team, clock())?
                        .iter()
                        .map(|m| delegation::with_command(m, &settings))
                        .collect::<Vec<_>>());
                }
                Action::DeclineProposals { ids } => {
                    if !permissions.allows(Permission::Assign)
                        || !permissions.allows(Permission::Approve)
                    {
                        return Err("permission denied".into());
                    }
                    let team = super::team_store::load(&team_path)?;
                    let c = host
                        .coordinators
                        .get_mut(&req.space_id)
                        .filter(|c| c.valid(app, &s.model, meta, &team))
                        .ok_or("stale_context")?;
                    c.decline(ids, &team, clock(), permissions)?;
                    response = host.snapshot(&view);
                }
                Action::ClearTasks => {
                    host.clear_tasks(&req.space_id, permissions)?;
                    response = host.snapshot(&view);
                }
                Action::AllowSession { ids, commands, at_once, total } => {
                    if !allow::may_allow(permissions) {
                        return Err("permission denied".into());
                    }
                    let team = super::team_store::load(&team_path)?;
                    let settings = agent_settings(app);
                    if team.approval_mode() != Approval::Ask {
                        return Err("invalid_params".into());
                    }
                    if !(1..=allow::MAX_AT_ONCE).contains(at_once)
                        || !(1..=allow::MAX_TOTAL).contains(total)
                    {
                        return Err("invalid_params".into());
                    }
                    let distinct: std::collections::HashSet<_> = ids.iter().collect();
                    if !(1..=MAX_BATCH_MEMBERS).contains(&ids.len())
                        || distinct.len() != ids.len()
                    {
                        return Err("invalid_params".into());
                    }
                    if ids.len() != commands.len() {
                        return Err("stale_context".into());
                    }
                    let (providers, replaced) = {
                        let c = host
                            .coordinators
                            .get_mut(&req.space_id)
                            .filter(|c| c.valid(app, &s.model, meta, &team))
                            .ok_or("stale_context")?;
                        let members = ids
                            .iter()
                            .map(|id| {
                                c.proposals
                                    .get(id)
                                    .filter(|p| p.until > clock() && p.revision == team.revision)
                                    .and_then(|p| p.member.as_ref())
                                    .ok_or("expired")
                            })
                            .collect::<Result<Vec<_>, _>>()?;
                        let providers =
                            allow::allow_providers(ids, commands, &members, &settings)?;
                        (providers, c.allow.take())
                    };
                    if let Some(old) = replaced {
                        allow::log_allow_end(&req.space_id, old.id, "replaced");
                    }
                    host.allow_seq = host.allow_seq.saturating_add(1);
                    let allowance = allow::Allowance {
                        id: host.allow_seq,
                        providers,
                        team_revision: team.revision,
                        root: root.to_owned(),
                        at_once: *at_once,
                        total: *total,
                        used: 0,
                        active: 0,
                        caller: allow::CallerProof::of(caller),
                        session: session.clone(),
                        rights: permissions,
                    };
                    if let Some(c) = host.coordinators.get_mut(&req.space_id) {
                        c.allow = Some(allowance.clone());
                    }
                    allow::log_allow_start(&req.space_id, &allowance);
                    response = host.snapshot(&view);
                    response["allowed"] = allowance.json();
                }
                Action::EndAllow => {
                    if !allow::may_end_allow(permissions) {
                        return Err("permission denied".into());
                    }
                    if let Some(c) = host.coordinators.get_mut(&req.space_id) {
                        if let Some(allow) = c.allow.take() {
                            allow::log_allow_end(&req.space_id, allow.id, "ended");
                        }
                    }
                    response = host.snapshot(&view);
                }
                Action::SetApproval { mode } => {
                    if !allow::may_set_approval(manage, permissions) {
                        return Err("permission denied".into());
                    }
                    let approval = Approval::parse(mode).ok_or("invalid_params")?;
                    if let Some(c) = host.coordinators.get_mut(&req.space_id) {
                        if let Some(allow) = c.allow.take() {
                            allow::log_allow_end(&req.space_id, allow.id, "approval_changed");
                        }
                    }
                    super::team_store::set_approval(&team_path, approval)?;
                    response = host.snapshot(&view);
                    response["approval"] = json!(approval.as_str());
                    if allow::may_set_approval(manage, permissions) {
                        response["canSetApproval"] = json!(true);
                    }
                }
                Action::Waiting => {
                    let viewer = Some((session.as_str(), permissions));
                    response = json!({"waiting":host.waiting(&req.space_id, viewer)});
                }
                Action::List => {
                    let team = super::team_store::load(&team_path)?;
                    let settings = agent_settings(app);
                    host.prune_allow(app, meta, &team, &settings, root, &req.space_id);
                    let ptys = app.state::<PtyState>();
                    let pane_present = |pane: u32, pty: u32| {
                        ptys.pane_target(pane, Some(pty)).is_some()
                    };
                    let extra = coordinator::list_extra(&coordinator::ListCtx {
                        host: &host,
                        space_id: &req.space_id,
                        team: &team,
                        settings: &settings,
                        model: &s.model,
                        meta,
                        root,
                        manage,
                        permissions,
                        pane_present: &pane_present,
                    });
                    if let Some(object) = extra.as_object() {
                        for (key, value) in object {
                            response[key] = value.clone();
                        }
                    }
                    response["canManage"] = json!(manage);
                    if let Some(c) = host.coordinators.get(&req.space_id).filter(|c| c.live) {
                        response["coordinatorName"] = json!(c.name);
                    }
                    if permissions.allows(Permission::Stop) {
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
                                let place = continuation::Place {
                                    model: &s.model,
                                    space: &req.space_id,
                                    root,
                                    epoch: req.activation_epoch,
                                    coordinator: Some(c.pty),
                                };
                                response["proposals"] = json!(host.pending_view(
                                    &place,
                                    c,
                                    &team,
                                    &settings,
                                    clock()
                                ));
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
                        // Only setApproval writes the approval mode.
                        let saved = super::team_store::save_settings(&team_path, team.clone())?;
                        host.settings_saved(&req.space_id, saved.mcp);
                        saved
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
                    host.leave(run_id, Some("stopped"));
                    response = host.snapshot(&view);
                }
                Action::DismissBrief { run_id, revision } => {
                    if !permissions.allows(Permission::Assign) {
                        return Err("permission denied".into());
                    }
                    host.live
                        .get_mut(run_id)
                        .filter(|r| stoppable(r, &req.space_id, req.activation_epoch, *revision))
                        .ok_or("stale_context")?
                        .paste = None;
                    response = host.snapshot(&view);
                }
                Action::SendMessage {
                    run_id,
                    revision,
                    request_id,
                    message,
                    artifact,
                } => {
                    if !permissions.allows(Permission::Assign) {
                        return Err("permission denied".into());
                    }
                    let (artifact_root, (tab, pane, pty)) = {
                        let live = host
                            .live
                            .get(run_id)
                            .filter(|r| stoppable(r, &req.space_id, req.activation_epoch, *revision))
                            .ok_or("stale_context")?;
                        let root = match artifact.as_deref() {
                            Some(path) => Some(confine_to_root(
                                meta.root.as_deref().unwrap_or_default(),
                                path,
                            )?),
                            None => None,
                        };
                        (root, (live.tab, live.pane, live.pty))
                    };
                    visible_leaf(app, &s.model, &req.space_id, tab, pane, pty)?;
                    let run = host.live.get_mut(run_id).ok_or("stale_context")?;
                    if run.complete {
                        return Err("stale_context".into());
                    }
                    let (root, relative) = match &artifact_root {
                        Some((base, rel)) => (Some(base.as_str()), Some(rel.as_str())),
                        None => (None, None),
                    };
                    run.inbox
                        .send("user", run_id, request_id, message, root, relative)
                        .map_err(failure)?;
                    response = host.snapshot(&view);
                }
                Action::ResolveArtifact {
                    run_id,
                    revision,
                    artifact,
                } => {
                    let (root, tab, pane, pty) = {
                        let live = host
                            .live
                            .get(run_id)
                            .filter(|r| stoppable(r, &req.space_id, req.activation_epoch, *revision))
                            .ok_or("stale_context")?;
                        (meta.root.as_deref().unwrap_or_default().to_owned(), live.tab, live.pane, live.pty)
                    };
                    visible_leaf(app, &s.model, &req.space_id, tab, pane, pty)?;
                    let base = dunce::canonicalize(&root).map_err(|_| "not_found")?;
                    let base = base.to_str().ok_or("not_found")?;
                    let authorized = host
                        .live
                        .get(run_id)
                        .and_then(|r| Some((r.inbox.list(run_id).ok()?, r.artifact.as_ref())))
                        .is_some_and(|(messages, reported)| {
                            let sent = messages.iter().filter_map(|m| m.result.as_ref());
                            artifact_authorized(sent.chain(reported), base, artifact)
                        });
                    if !authorized {
                        return Err("permission denied".into());
                    }
                    response["path"] = json!(resolve_in_root(base, artifact)?);
                }
                Action::Takeover { run_id, revision } => {
                    host.take_over(&view, run_id, *revision)?;
                    response = host.snapshot(&view);
                }
                Action::ReturnRun { run_id, revision } => {
                    host.return_run(&view, run_id, *revision)?;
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
                    let coordinator = host
                        .coordinators
                        .get(&req.space_id)
                        .filter(|c| c.valid(app, &s.model, meta, &team))
                        .map(|c| c.pty);
                    let scope = ReviewScope {
                        root,
                        session: &session,
                        epoch: req.activation_epoch,
                        coordinator,
                    };
                    let place = continuation::Place {
                        model: &s.model,
                        space: &req.space_id,
                        root,
                        epoch: req.activation_epoch,
                        coordinator,
                    };
                    let resumes = host.resumes(&place, members);
                    let Review { members: effective, digest, .. } =
                        review(&scope, &team, &agent_settings(app), members, &resumes)?;
                    response["members"] = json!(members
                        .iter()
                        .enumerate()
                        .map(|(i, m)| delegation::member_view(
                            &host,
                            &agent_settings(app),
                            m,
                            resumes[i].as_deref(),
                            effective[i].title.as_deref(),
                        ))
                        .collect::<Vec<_>>());
                    let members = &effective;
                    let key = key(request_id)?;
                    let deadline = view.now_ms + delegation::PROPOSAL_TTL_MS;
                    // One open review per window or device: a new one replaces
                    // what a reload or a closed panel left behind.
                    let owner = ticket_owner(caller, owner_override);
                    host.void_reviews(&req.space_id, |t| t.owner == owner && t.key != key);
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
                            space: req.space_id.clone(),
                            owner: owner.clone(),
                            key,
                            digest,
                            batch,
                            deadline,
                            state: TicketState::Pending,
                            resumes,
                        });
                }
                Action::Cancel {
                    request_id,
                    approval_id,
                } => {
                    let key = key(request_id)?;
                    if !host.tickets.contains_key(approval_id) {
                        return Err(host.missing_review(approval_id));
                    }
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
                    let coordinator = host
                        .coordinators
                        .get(&req.space_id)
                        .filter(|c| c.valid(app, &s.model, meta, &team))
                        .map(|c| c.pty);
                    let scope = ReviewScope {
                        root,
                        session: &session,
                        epoch: req.activation_epoch,
                        coordinator,
                    };
                    let place = continuation::Place {
                        model: &s.model,
                        space: &req.space_id,
                        root,
                        epoch: req.activation_epoch,
                        coordinator,
                    };
                    let resumes = host.approval_resumes(approval_id, &place, members);
                    let Review { members: effective, launches, continues, digest } =
                        review(&scope, &team, &agent_settings(app), members, &resumes)?;
                    let members = &effective;
                    let ticket = host
                        .tickets
                        .get(approval_id)
                        .ok_or_else(|| host.missing_review(approval_id))?;
                    ticket.check_review(&key, &digest)?;
                    let batch = ticket.batch.clone();
                    // The second pass, after the old process ended, is already begun.
                    let first = i == 0 && claimed.is_none();
                    if first {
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
                            if first {
                                if let Some(t) = host.tickets.get_mut(approval_id) {
                                    t.abandon_approval();
                                }
                            }
                            return Err(error);
                        }
                    };
                    if first {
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
                    let mut closed = Vec::new();
                    if continues[i] {
                        let session = resumes[i].as_deref();
                        let Some((old, _)) = &claimed else {
                            let ptys = app.state::<PtyState>();
                            claimed = Some(host.claim(&view, &place, &members[i], session, |pty| {
                                crate::modules::pty::worker::stop(&ptys, pty)
                            })?);
                            return Ok(response);
                        };
                        if session.is_none_or(|id| continuation::open_elsewhere(&s.model, id, *old)) {
                            return Err("stale_context".into());
                        }
                        // The old pane gives the session up, so its usage moves
                        // to the new run and no restart resumes it there.
                        closed = super::usage::replace_leaf_session(
                            &mut staged.model,
                            &s.path,
                            *old,
                            None,
                            &host,
                            super::usage::change_time(),
                        )
                        .unwrap_or_default();
                    }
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
                            meta.terminal_window(),
                            staged.tab,
                            staged.leaf,
                            &staged.root,
                            &launches[i],
                        );
                        let (spawn, ended) = match spawn {
                            Ok((pty, ended)) => (Ok(pty), ended),
                            Err(error) => (Err(error), Default::default()),
                        };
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
                        let started = clock();
                        host.live.insert(
                            start.run_id.clone(),
                            Live {
                                inbox: mailbox::Mailbox::default(),
                                provider: members[i].provider.clone(),
                                model: members[i].model.clone(),
                                title: members[i]
                                    .title
                                    .clone()
                                    .unwrap_or_else(|| member.tab_name.clone()),
                                started_at: started,
                                updated_at: started,
                                report: None,
                                report_state: None,
                                artifact: None,
                                paste: launches[i].manual.then(|| members[i].brief.clone()),
                                coordinator,
                                owner_session: session.clone(),
                                role: members[i].role.clone(),
                                task_revision: 1,
                                complete: false,
                                talk: continuation::Talk::new(&staged.root.to_string_lossy(), ended),
                                continued: continues[i],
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
                                allow_id: allow_id_override,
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
                        host.tasks.touch(&req.space_id);
                        service.changed(s);
                        if let Some(t) = host.tickets.get_mut(approval_id) {
                            t.commit_member(i + 1 == count);
                        }
                        Ok(())
                    })();
                    attempt?;
                    claimed = None;
                    super::usage::record_changes(closed);
                    response = host.snapshot(&view);
                }
            }
            Ok(response)
            })();
            let writes = host.take_task_writes();
            drop(host);
            tasks::flush(writes);
            outcome
        });
        // Wait without any lock, then admit the same member again.
        let admission = admission.and_then(|value| match &claimed {
            Some((_, ended)) if !ended.wait(continuation::END_TIMEOUT) => {
                Err(continuation::STILL_RUNNING.to_owned())
            }
            _ => Ok(value),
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
        if claimed.is_none() {
            i += 1;
        }
    }
    Ok(result)
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use terax_state::workspace::TabEdge;

    pub(in super::super) fn start_run(workers: &mut Workers, space: &str, id: &str, pty: u32) {
        let run = Live { pty, name: id.into(), coordinator: Some(2), ..live(space) };
        workers.live.insert(id.into(), run);
    }

    pub(in super::super) fn exit_run(workers: &mut Workers, id: &str) {
        workers.retire(id);
    }

    pub(super) fn ticket() -> Ticket {
        Ticket {
            space: "space".into(),
            owner: "main".into(),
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
            resumes: Vec::new(),
        }
    }


    #[test]
    fn every_way_out_of_live_records_a_task_state_once() {
        let mut workers = Workers::default();
        let mut done = live("space");
        done.title = "Fix the import".into();
        done.set_report_state("finished", None, None);
        workers.live.insert("done".into(), done);
        workers.leave("done", None);
        assert!(!workers.live.contains_key("done"));

        let mut ended = live("space");
        ended.title = "No report".into();
        workers.live.insert("ended".into(), ended);
        workers.leave("ended", None);

        let mut stopped = live("space");
        stopped.title = "Stopped".into();
        stopped.set_report_state("half", None, None);
        workers.live.insert("stopped".into(), stopped);
        workers.leave("stopped", Some("stopped"));

        let mut failed = live("space");
        failed.title = "Failed".into();
        failed.set_report_state("boom", None, Some("failed"));
        workers.live.insert("failed".into(), failed);
        workers.leave("failed", None);

        let finished = workers.tasks.finished("space");
        let state = |id: &str| {
            finished.iter().find(|t| t.task_id == id).map(|t| t.state.clone())
        };
        assert_eq!(state("done").as_deref(), Some("done"));
        assert_eq!(state("ended").as_deref(), Some("ended"));
        assert_eq!(state("stopped").as_deref(), Some("stopped"));
        assert_eq!(state("failed").as_deref(), Some("failed"));
        assert_eq!(finished[0].task_id, "failed", "newest first");
        assert!(finished.iter().all(|t| t.title != "tab" && !t.title.is_empty()));
        let scope = SpaceScope::new("boot", "space", "sess").unwrap();
        let snapshot = workers.snapshot(&host_view(&scope));
        assert_eq!(snapshot["runs"].as_array().unwrap().len(), 0);
        assert_eq!(snapshot["finished"].as_array().unwrap().len(), 4);
    }

    #[test]
    fn finished_tasks_keep_the_newest_fifty() {
        let mut workers = Workers::default();
        for i in 0..51 {
            let run = Live { name: format!("w{i}"), title: format!("t{i}"), ..live("space") };
            workers.live.insert(format!("r{i}"), run);
            workers.leave(&format!("r{i}"), None);
        }
        let finished = workers.tasks.finished("space");
        assert_eq!(finished.len(), 50);
        assert_eq!(finished[0].task_id, "r50");
        assert!(!finished.iter().any(|t| t.task_id == "r0"));
        assert!(finished.iter().any(|t| t.task_id == "r1"));
    }

    #[test]
    fn after_a_reload_a_running_task_is_unknown_and_nothing_starts() {
        let dir = tempfile::tempdir().unwrap();
        let workspace = dir.path().join("workspace.json");
        let path = super::super::team_store::tasks_path(&workspace, "space", "/root").unwrap();
        let mut workers = Workers::default();
        workers.tasks.ensure("space", path.clone());
        let run = Live {
            title: "Long task".into(),
            started_at: 12,
            updated_at: 34,
            ..live("space")
        };
        workers.live.insert("run".into(), run);
        workers.tasks.touch("space");
        let writes = workers.take_task_writes();
        assert_eq!(writes.len(), 1);
        tasks::flush(writes);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        let mut reloaded = Workers::default();
        reloaded.tasks.ensure("space", path);
        let finished = reloaded.tasks.finished("space");
        assert_eq!(finished.len(), 1);
        assert_eq!(
            (&finished[0].task_id, &finished[0].title, &finished[0].state),
            (&"run".to_string(), &"Long task".to_string(), &"unknown".to_string())
        );
        assert_eq!((finished[0].started_at, finished[0].ended_at), (12, 34));
        assert!(reloaded.live.is_empty() && reloaded.coordinators.is_empty());
        assert!(reloaded.tickets.is_empty());
    }

    #[test]
    fn the_task_file_holds_no_brief_messages_session_id_or_command() {
        let dir = tempfile::tempdir().unwrap();
        let path = super::super::team_store::tasks_path(
            &dir.path().join("workspace.json"),
            "space",
            "/root",
        )
        .unwrap();
        let mut workers = Workers::default();
        workers.tasks.ensure("space", path.clone());
        let mut run = live("space");
        run.title = "Visible title".into();
        run.paste = Some("SECRET BRIEF TEXT".into());
        run.talk.seen("SESSION-SECRET-ID");
        run.inbox
            .send("user", "run", "req", "SECRET MESSAGE", None, None)
            .unwrap();
        workers.live.insert("run".into(), run);
        workers.tasks.touch("space");
        let writes = workers.take_task_writes();
        let text = String::from_utf8(writes[0].1.clone()).unwrap();
        for secret in ["SECRET BRIEF TEXT", "SESSION-SECRET-ID", "SECRET MESSAGE"] {
            assert!(!text.contains(secret), "{secret}");
        }
        for field in ["brief", "messages", "command", "session", "env"] {
            assert!(!text.contains(field), "{field}");
        }
        assert!(text.contains("Visible title"));

        workers.leave("run", None);
        assert!(workers.tasks.finished("space")[0].state == "ended");
    }

    #[test]
    fn a_damaged_or_oversized_task_file_is_empty_and_left_as_it_was() {
        let dir = tempfile::tempdir().unwrap();
        let path = super::super::team_store::tasks_path(
            &dir.path().join("workspace.json"),
            "space",
            "/root",
        )
        .unwrap();
        for bytes in [
            b"not json".to_vec(),
            vec![b'x'; 256 * 1024 + 1],
            b"{\"tasks\":[{\"taskId\":1}]}".to_vec(),
        ] {
            std::fs::write(&path, &bytes).unwrap();
            let mut workers = Workers::default();
            workers.tasks.ensure("space", path.clone());
            assert!(workers.tasks.finished("space").is_empty());
            assert_eq!(std::fs::read(&path).unwrap(), bytes, "must stay as it was");
        }
    }

    #[test]
    fn another_space_sees_no_finished_tasks() {
        let run = live("a");
        let workspace = std::path::Path::new("/tmp/workspace.json");
        assert_ne!(
            super::super::team_store::tasks_path(workspace, "a", "/root").unwrap(),
            super::super::team_store::tasks_path(workspace, "b", "/root").unwrap()
        );
        let mut workers = Workers::default();
        workers.tasks.finish("a", tasks::Task::finished("r", &run, "done", 1));
        assert_eq!(workers.tasks.finished("a").len(), 1);
        assert!(workers.tasks.finished("b").is_empty());
        let scope = SpaceScope::new("boot", "b", "sess").unwrap();
        let snapshot = workers.snapshot(&host_view(&scope));
        assert!(snapshot["finished"].as_array().unwrap().is_empty());
        assert!(snapshot["runs"].as_array().unwrap().is_empty());
    }

    #[test]
    fn clear_tasks_refuses_without_assign_and_empties_finished() {
        let run = live("space");
        let mut workers = Workers::default();
        workers.tasks.finish("space", tasks::Task::finished("r", &run, "done", 1));
        assert_eq!(
            workers.clear_tasks("space", Permissions::none()).unwrap_err(),
            "permission denied"
        );
        assert_eq!(workers.tasks.finished("space").len(), 1);
        workers
            .clear_tasks("space", Permissions::none().allow(Permission::Assign))
            .unwrap();
        assert!(workers.tasks.finished("space").is_empty());
    }

    #[test]
    fn a_question_report_raises_waiting_and_a_progress_report_clears_it() {
        let mut workers = Workers::default();
        let mut run = live("space");
        run.coordinator = Some(2);
        run.title = "Ask".into();
        run.started_at = 100;
        run.set_report_state("need a choice", None, Some("question"));
        workers.live.insert("q".into(), run);
        workers
            .coordinators
            .insert("space".into(), delegation::tests::coordinator(5, true, 2));
        let assign = Permissions::none().allow(Permission::Assign);
        assert_eq!(workers.waiting("space", Some(("s", assign))), 1);
        assert_eq!(workers.waiting("space", Some(("s", Permissions::none()))), 0);
        let scope = SpaceScope::new("boot", "space", "s").unwrap();
        let row = |w: &Workers| w.snapshot(&host_view(&scope))["runs"][0].clone();
        let shown = row(&workers);
        assert_eq!(shown["status"], "question");
        assert_eq!(shown["title"], "Ask");
        assert_eq!(shown["startedAt"], 100);
        assert!(shown["updatedAt"].as_u64().is_some());

        workers.live.get_mut("q").unwrap().set_report_state("failed", None, Some("failed"));
        assert_eq!(row(&workers)["status"], "failed");
        workers.live.get_mut("q").unwrap().set_report_state("working", None, None);
        assert_eq!(row(&workers)["status"], "reported");
        assert_eq!(workers.waiting("space", Some(("s", assign))), 0);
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
    fn a_command_changed_after_the_review_refuses_the_approval() {
        use super::super::worker_request::{tests::settings, Member};
        let scope = ReviewScope { root: "/root", session: "s", epoch: 1, coordinator: None };
        let members = [Member {
            provider: "codex".into(),
            tab_name: "a".into(),
            brief: "b".into(),
            ..Default::default()
        }];
        let digest = |args: &str| {
            review(&scope, &Default::default(), &settings(args), &members, &[]).unwrap().digest
        };
        let ticket = Ticket { digest: digest("--safe"), ..ticket() };
        assert_eq!(ticket.check_review("key", &digest("--safe")), Ok(()));
        for (key, args) in [("key", "--yolo"), ("other", "--safe")] {
            assert_eq!(ticket.check_review(key, &digest(args)), Err("stale_context".into()));
        }
    }

    #[test]
    fn requests_are_refused_while_off_and_after_off_and_on() {
        let mut model = Workspace::new();
        let create = WorkspaceCommand::CreateSpace {
            name: "A".into(),
            root: None,
            env: WorkspaceEnv::default(),
        };
        model.apply(create, 1.).unwrap();
        let toggle = |model: &mut Workspace, enabled| {
            let meta = &model.spaces()[0].meta;
            let (space_id, now) = (meta.id.clone(), meta.orchestration.unwrap_or_default());
            let command = WorkspaceCommand::SetOrchestration {
                space_id,
                enabled,
                expected_revision: now.revision,
                activation_epoch: now.activation_epoch,
            };
            model.apply(command, 2.).unwrap();
            let meta = &model.spaces()[0].meta;
            u64::from(meta.orchestration.unwrap().activation_epoch)
        };
        let check = |model: &Workspace, epoch| check_enabled(&model.spaces()[0].meta, epoch);
        assert_eq!(check(&model, 0), Err("orchestration_disabled".into()));
        let first = toggle(&mut model, true);
        assert_eq!(check(&model, first), Ok(()));
        let off = toggle(&mut model, false);
        assert_eq!(check(&model, off), Err("orchestration_disabled".into()));
        let second = toggle(&mut model, true);
        assert_eq!(check(&model, first), Err("stale_context".into()));
        assert_eq!(check(&model, second), Ok(()));
    }

    #[test]
    fn nothing_starts_without_an_approval() {
        let mut workers = Workers::default();
        let scope = SpaceScope::new("boot", "space", "sess").unwrap();
        let batch = reserve(&mut workers, &scope, "req", &["a"]).unwrap();
        let member = &batch.members[0].member_id;
        let begin = |workers: &mut Workers| {
            let view = host_view(&scope);
            workers.registry.begin_member(&view, &batch.batch_id, member, |_| true).map(|_| ())
        };
        assert_eq!(begin(&mut workers), Err(RegistryError::ApprovalRequired));
        let mut no_approve = host_view(&scope);
        no_approve.permissions = Permissions::none().allow(Permission::Assign);
        assert!(workers
            .registry
            .decide_approval(&no_approve, &batch.approval_id, ApprovalDecision::Allow)
            .is_err());
        assert_eq!(begin(&mut workers), Err(RegistryError::ApprovalRequired));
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

    pub(super) fn live(space: &str) -> Live {
        Live {
            inbox: Default::default(),
            provider: "codex".into(),
            model: None,
            title: "tab".into(),
            started_at: 0,
            updated_at: 0,
            skills: Vec::new(),
            owner_session: "sess".into(),
            coordinator: None,
            role: Some("worker".into()),
            report: None,
            report_state: None,
            artifact: None,
            paste: None,
            task_revision: 0,
            complete: false,
            talk: Default::default(),
            continued: false,
            space: space.into(),
            tab: 1,
            pane: 2,
            pty: 3,
            name: "tab".into(),
            revision: 4,
            manual: false,
            hidden: false,
            epoch: 5,
            allow_id: None,
        }
    }

    /// Two spawned workers of one provider, bound to real staged tabs.
    pub(super) fn two_live_workers() -> (Workers, Workspace, SpaceScope, [String; 2]) {
        let mut model = Workspace::new();
        let root = std::env::current_dir().unwrap();
        model
            .apply(
                WorkspaceCommand::CreateSpace {
                    name: "A".into(),
                    root: Some(root.to_string_lossy().into_owned()),
                    env: WorkspaceEnv::default(),
                },
                1.,
            )
            .unwrap();
        let space = model.active_id().unwrap().to_owned();
        let scope = SpaceScope::new("boot", &space, "sess").unwrap();
        let mut workers = Workers::default();
        let batch = reserve(&mut workers, &scope, "req", &["alpha", "beta"]).unwrap();
        workers
            .registry
            .decide_approval(&host_view(&scope), &batch.approval_id, ApprovalDecision::Allow)
            .unwrap();
        let mut ids = Vec::new();
        for (pty, member) in (10..).zip(&batch.members) {
            let staged =
                super::super::worker_tabs::stage(&model, &space, &member.tab_name).unwrap();
            workers
                .registry
                .begin_member(&host_view(&scope), &batch.batch_id, &member.member_id, |_| true)
                .unwrap();
            let record = workers
                .registry
                .finish_spawn(
                    &host_view(&scope),
                    &batch.batch_id,
                    &member.member_id,
                    SpawnOutcome::Started(SpawnBinding {
                        pane_id: staged.leaf.to_string(),
                        pty_instance_id: pty.to_string(),
                        pty_generation: u64::from(pty),
                        boot_id: None,
                        provider_session_id: None,
                    }),
                )
                .unwrap();
            let run_id = record.run_id.unwrap();
            workers.live.insert(
                run_id.clone(),
                Live {
                    tab: staged.tab,
                    pane: staged.leaf,
                    pty,
                    name: member.tab_name.clone(),
                    ..live(&space)
                },
            );
            model = staged.model;
            ids.push(run_id);
        }
        (workers, model, scope, ids.try_into().unwrap())
    }

    pub(super) fn host_view(scope: &SpaceScope) -> HostView<'_> {
        HostView {
            scope,
            enabled: true,
            activation_epoch: 5,
            permissions: Permissions::none()
                .allow(Permission::Assign)
                .allow(Permission::Approve),
            now_ms: 0,
        }
    }

    fn reserve(
        workers: &mut Workers,
        scope: &SpaceScope,
        key: &str,
        names: &[&str],
    ) -> Result<ReservedBatch, RegistryError> {
        workers.registry.reserve_batch(
            &host_view(scope),
            ReserveRequest {
                idempotency_key: key.into(),
                fingerprint: "digest".into(),
                deadline_ms: 100,
                members: names
                    .iter()
                    .map(|name| MemberSpec {
                        tab_name: (*name).into(),
                        provider: "codex".into(),
                        fingerprint: "brief".into(),
                    })
                    .collect(),
            },
        )
    }

    #[test]
    fn saving_settings_voids_pending_reservations_and_keeps_runs() {
        let (mut workers, _, scope, [a, b]) = two_live_workers();
        let hold = |workers: &mut Workers, key: &str, space: &str| {
            let batch = reserve(workers, &scope, key, &["third"]).unwrap();
            let id = batch.approval_id.clone();
            workers.tickets.insert(id.clone(), Ticket { space: space.into(), batch, ..ticket() });
            id
        };
        let old = hold(&mut workers, "old", &scope.space_id);
        assert_eq!(
            reserve(&mut workers, &scope, "full", &["fourth"]),
            Err(RegistryError::SlotLimit)
        );
        workers.settings_saved("other", true);
        assert!(workers.tickets.contains_key(&old));
        workers.settings_saved(&scope.space_id, true);
        assert!(!workers.tickets.contains_key(&old));
        assert!(workers.live.contains_key(&a) && workers.live.contains_key(&b));
        // The slot is free again for a reservation under the new settings.
        hold(&mut workers, "new", &scope.space_id);
    }

    #[test]
    fn an_abandoned_review_frees_its_slots() {
        let scope = SpaceScope::new("boot", "space", "sess").unwrap();
        let names = ["a", "b", "c"];
        let held = || {
            let mut workers = Workers::default();
            let batch = reserve(&mut workers, &scope, "old", &names).unwrap();
            let id = batch.approval_id.clone();
            workers.tickets.insert(id.clone(), Ticket { batch, ..ticket() });
            assert!(reserve(&mut workers, &scope, "new", &names).is_err());
            (workers, id)
        };
        let again = |workers: &mut Workers, now_ms, activation_epoch| {
            let view = HostView { now_ms, activation_epoch, ..host_view(&scope) };
            workers.registry.observe_control(&view).unwrap();
            workers.registry.reserve_batch(&view, ReserveRequest {
                idempotency_key: "new".into(),
                fingerprint: "digest".into(),
                deadline_ms: now_ms + delegation::PROPOSAL_TTL_MS,
                members: names.map(|name| MemberSpec {
                    tab_name: name.into(),
                    provider: "codex".into(),
                    fingerprint: "brief".into(),
                }).into(),
            })
        };

        // Expired: `reserve` sets a deadline of 100.
        let (mut workers, id) = held();
        assert!(again(&mut workers, 100, 5).is_err());
        assert_eq!(workers.missing_review(&id), "stale_context");
        again(&mut workers, 101, 5).unwrap();
        assert!(workers.missing_review(&id).contains("expired"));

        // Cancelled.
        let (mut workers, id) = held();
        workers.registry.decide_approval(&host_view(&scope), &id, ApprovalDecision::Deny).unwrap();
        again(&mut workers, 1, 5).unwrap();
        assert_eq!(workers.missing_review(&id), "stale_context");

        // OFF and ON again.
        again(&mut held().0, 1, 7).unwrap();

        // Replaced by the same window's next review, never by another's.
        let (mut workers, id) = held();
        workers.void_reviews("space", |t| t.owner == "other");
        workers.void_reviews("elsewhere", |_| true);
        assert!(workers.tickets.contains_key(&id));
        workers.void_reviews("space", |t| t.owner == "main");
        again(&mut workers, 1, 5).unwrap();

        // Never once its approval has started.
        let (mut workers, id) = held();
        workers.tickets.get_mut(&id).unwrap().begin_approval().unwrap();
        workers.void_reviews("space", |_| true);
        assert!(workers.tickets.contains_key(&id));
    }

    fn rename(model: &mut Workspace, tab: u32, title: &str) {
        model
            .apply(WorkspaceCommand::RenameTab { tab_id: tab, title: title.into() }, 2.)
            .unwrap();
    }

    fn follow(workers: &mut Workers, model: &Workspace) {
        for run in workers.live.values_mut() {
            run.follow_tab(model, 5);
        }
    }

    fn send(workers: &mut Workers, id: &str, request: &str, text: &str) {
        let run = workers.live.get_mut(id).unwrap();
        run.inbox.send("user", id, request, text, None, None).unwrap();
    }

    #[test]
    fn swap_cwd_change_and_rename_keep_messages_and_reports_on_the_original_run() {
        let (mut workers, mut model, scope, [a, b]) = two_live_workers();
        let space = scope.space_id.clone();
        let (tab_a, tab_b) = (workers.live[&a].tab, workers.live[&b].tab);
        send(&mut workers, &a, "m1", "for alpha");
        workers.live.get_mut(&a).unwrap().report = Some("alpha report".into());

        let place = WorkspaceCommand::PlaceTab {
            tab_id: tab_b,
            target_tab_id: tab_a,
            edge: TabEdge::Before,
        };
        model.apply(place, 2.).unwrap();
        let order: Vec<_> = model.spaces()[0].tabs.iter().map(|t| t.id).collect();
        let at = |tab| order.iter().position(|id| *id == tab).unwrap();
        assert!(at(tab_b) < at(tab_a), "the tabs must really swap");
        let leaf_id = workers.live[&a].pane;
        let cwd = PaneAction::SetCwd { leaf_id, cwd: "/elsewhere".into() };
        model.apply_pane(tab_a, cwd).unwrap();
        assert!(model.pane_cwd_matches(tab_a, leaf_id, "/elsewhere"));
        rename(&mut model, tab_a, "gamma");
        follow(&mut workers, &model);

        // Both sends are repeated, as a client does after a lost response.
        for _ in 0..2 {
            send(&mut workers, &a, "m2", "after rename");
            send(&mut workers, &b, "m2", "for beta");
        }
        assert_eq!(workers.run_for_pty(&space, 10), Some(a.clone()));
        assert_eq!(workers.run_for_pty(&space, 11), Some(b.clone()));
        let snapshot = workers.snapshot(&host_view(&scope));
        let runs = snapshot["runs"].as_array().unwrap();
        assert_eq!(runs.len(), 2);
        let row = |id: &str| runs.iter().find(|r| r["runId"] == id).unwrap();
        let texts = |id: &str| {
            let list = row(id)["messages"].as_array().unwrap();
            list.iter().map(|m| m["text"].as_str().unwrap()).collect::<Vec<_>>()
        };
        assert_eq!(row(&a)["tabName"], "gamma");
        assert_eq!(row(&a)["report"], "alpha report");
        assert_eq!(texts(&a), ["for alpha", "after rename"]);
        assert_eq!(row(&b)["tabName"], "beta");
        assert_eq!(row(&b)["report"], Value::Null);
        assert_eq!(texts(&b), ["for beta"]);
    }

    #[test]
    fn renamed_worker_never_receives_mail_for_a_reused_or_duplicate_name() {
        let (mut workers, mut model, scope, [a, b]) = two_live_workers();
        let (tab_a, tab_b) = (workers.live[&a].tab, workers.live[&b].tab);
        rename(&mut model, tab_a, "gamma");
        follow(&mut workers, &model);
        // The registry holds the assigned name until the worker exits.
        assert_eq!(
            reserve(&mut workers, &scope, "old", &["alpha"]),
            Err(RegistryError::AmbiguousTab)
        );
        // The new name is a separate assignment with its own run.
        let fresh = reserve(&mut workers, &scope, "new", &["gamma"]).unwrap();
        assert!(![&a, &b].contains(&&fresh.members[0].run_id));

        // The other worker now takes the freed title; the run id still decides.
        rename(&mut model, tab_b, "alpha");
        follow(&mut workers, &model);
        send(&mut workers, &b, "m1", "for run b");
        assert_eq!(workers.live[&a].name, "gamma");
        assert_eq!(workers.live[&b].name, "alpha");
        assert!(workers.live[&a].inbox.list(&a).unwrap().is_empty());
        assert_eq!(workers.live[&b].inbox.list(&b).unwrap().len(), 1);

        // Exit frees the assigned name, and reuse gets another run id.
        workers.registry.record_exit(&host_view(&scope), &a, "10").unwrap();
        let reused = reserve(&mut workers, &scope, "reuse", &["alpha"]).unwrap();
        assert!(![&a, &b, &fresh.members[0].run_id].contains(&&reused.members[0].run_id));
    }

    #[test]
    fn empty_name_is_refused_and_same_name_in_another_space_stays_separate() {
        let (mut workers, mut model, scope, [a, _]) = two_live_workers();
        for name in ["", " ", " alpha"] {
            assert_eq!(
                reserve(&mut workers, &scope, "empty", &[name]),
                Err(RegistryError::InvalidParams)
            );
        }
        assert!(super::super::worker_tabs::stage(&model, &scope.space_id, "").is_err());

        let root = model.spaces()[0].meta.root.clone();
        let create = WorkspaceCommand::CreateSpace {
            name: "B".into(),
            root,
            env: WorkspaceEnv::default(),
        };
        model.apply(create, 2.).unwrap();
        let other = model.active_id().unwrap().to_owned();
        assert_ne!(other, scope.space_id);
        let other_scope = SpaceScope::new("boot", &other, "sess").unwrap();
        let batch = reserve(&mut workers, &other_scope, "req", &["alpha"]).unwrap();
        let run_id = batch.members[0].run_id.clone();
        assert_ne!(run_id, a);
        let staged = super::super::worker_tabs::stage(&model, &other, "alpha").unwrap();
        let run = Live { tab: staged.tab, pane: staged.leaf, pty: 12, ..live(&other) };
        workers.live.insert(run_id.clone(), run);
        follow(&mut workers, &staged.model);
        send(&mut workers, &run_id, "m1", "other space");
        assert!(workers.live[&a].inbox.list(&a).unwrap().is_empty());
        assert_eq!(workers.run_for_pty(&scope.space_id, 12), None);
        assert_eq!(workers.run_for_pty(&other, 12), Some(run_id.clone()));
        let ids = |scope| {
            let snapshot = workers.snapshot(&host_view(scope));
            let runs = snapshot["runs"].as_array().unwrap();
            runs.iter().map(|r| r["runId"].as_str().unwrap().to_owned()).collect::<Vec<_>>()
        };
        assert_eq!(ids(&other_scope), [run_id]);
        assert_eq!(ids(&scope).len(), 2);
    }

    #[test]
    fn private_or_moved_tab_hides_the_run_and_keeps_it_manual() {
        let (mut workers, mut model, scope, [a, b]) = two_live_workers();
        let (tab_a, tab_b) = (workers.live[&a].tab, workers.live[&b].tab);
        let set_private = |model: &mut Workspace, private| {
            let tabs = &mut model.spaces_mut()[0].tabs;
            let tab = tabs.iter_mut().find(|t| t.id == tab_a).unwrap();
            let TabKind::Terminal(terminal) = &mut tab.kind else {
                panic!("worker tab must be a terminal");
            };
            terminal.private = private;
        };
        let visible = |workers: &Workers| {
            workers.snapshot(&host_view(&scope))["runs"].as_array().unwrap().len()
        };
        set_private(&mut model, true);
        follow(&mut workers, &model);
        assert!(!stoppable(&workers.live[&a], &scope.space_id, 5, 4));
        assert!(stoppable(&workers.live[&b], &scope.space_id, 5, 4));
        assert_eq!(visible(&workers), 1);

        // Leaving private mode shows the run but does not restore agent control.
        set_private(&mut model, false);
        follow(&mut workers, &model);
        assert_eq!(visible(&workers), 2);
        assert!(!stoppable(&workers.live[&a], &scope.space_id, 5, 4));

        let create = WorkspaceCommand::CreateSpace {
            name: "B".into(),
            root: None,
            env: WorkspaceEnv::default(),
        };
        model.apply(create, 2.).unwrap();
        let target_space_id = model.active_id().unwrap().to_owned();
        model
            .apply(WorkspaceCommand::MoveTab { tab_id: tab_b, target_space_id }, 3.)
            .unwrap();
        follow(&mut workers, &model);
        assert!(!stoppable(&workers.live[&b], &scope.space_id, 5, 4));
        assert_eq!(visible(&workers), 1);
    }

    #[test]
    fn host_requests_cannot_complete_or_follow_up_a_run() {
        let parse = |action: Value| {
            serde_json::from_value::<Request>(json!({
                "spaceId":"s","activationEpoch":1,"bootId":"b","action":action
            }))
        };
        assert!(parse(json!({"kind":"takeover","runId":"r","revision":1})).is_ok());
        for kind in ["taskComplete", "complete", "followUp", "taskReport"] {
            assert!(
                parse(json!({"kind":kind,"runId":"r","revision":1})).is_err(),
                "{kind} must be refused"
            );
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
        // Assign is absent here, so nobody can send; a completed worker is
        // refused even when the caller later gains Assign.
        assert_eq!(by_id("running")["canSend"], false);
        let sender = workers.snapshot(&view(Permissions::none().allow(Permission::Assign)));
        let sent = sender["runs"].as_array().unwrap();
        let can_send = |id: &str| {
            sent.iter().find(|r| r["runId"] == id).unwrap()["canSend"].clone()
        };
        assert_eq!(can_send("running"), true);
        assert_eq!(can_send("complete"), false);
        assert_eq!(can_send("manual"), false);
        let denied = workers.snapshot(&view(Permissions::none()));
        assert!(denied["runs"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["canStop"] == false));
    }

    #[test]
    fn manual_brief_waits_for_a_person_until_a_report_or_a_dismissal() {
        let mut workers = Workers::default();
        let waiting = Live { paste: Some("do it".into()), ..live("space") };
        workers.live.insert("r".into(), waiting);
        let scope = SpaceScope::new("boot", "space", "sess").unwrap();
        let row = |workers: &Workers, permissions| {
            let view = HostView { permissions, ..host_view(&scope) };
            workers.snapshot(&view)["runs"][0].clone()
        };
        let assign = Permissions::none().allow(Permission::Assign);
        let shown = row(&workers, assign);
        assert_eq!((&shown["status"], &shown["brief"]), (&json!("waiting_paste"), &json!("do it")));
        let viewer = row(&workers, Permissions::none());
        assert_eq!((&viewer["status"], viewer.get("brief")), (&json!("waiting_paste"), None));

        workers.live.get_mut("r").unwrap().set_report("started", None);
        let shown = row(&workers, assign);
        assert_eq!((&shown["status"], shown.get("brief")), (&json!("reported"), None));

        let run = workers.live.get_mut("r").unwrap();
        *run = Live { paste: None, ..live("space") };
        assert_eq!(row(&workers, assign)["status"], "running");
        let dismiss = json!({"spaceId":"s","activationEpoch":1,"bootId":"b",
            "action":{"kind":"dismissBrief","runId":"r","revision":1}});
        assert!(serde_json::from_value::<Request>(dismiss).is_ok());
    }

    #[test]
    fn stopped_run_is_removed_so_a_duplicate_call_is_stale() {
        let mut workers = Workers::default();
        workers.live.insert("r".into(), live("space"));
        assert!(workers.live.remove("r").is_some());
        assert!(!workers.live.contains_key("r"));
    }

    fn view_with(scope: &SpaceScope, permissions: Permissions) -> HostView<'_> {
        HostView { permissions, ..host_view(scope) }
    }

    #[test]
    fn returning_a_taken_over_run_revives_nothing_older() {
        let (mut workers, model, scope, [a, b]) = two_live_workers();
        let space = scope.space_id.clone();
        for run in workers.live.values_mut() {
            run.coordinator = Some(2);
            run.revision = 1;
        }
        let bind = |live, pty| delegation::tests::coordinator(5, live, pty);
        workers.coordinators.insert(space.clone(), bind(true, 2));
        let all = view_with(&scope, Permissions::none().allow(Permission::Takeover));
        let offered = |w: &Workers, id: &str| {
            let runs = w.snapshot(&all)["runs"].clone();
            let row = runs.as_array().unwrap().iter().find(|r| r["runId"] == id).unwrap().clone();
            row["canReturn"].as_bool().unwrap()
        };
        assert!(!offered(&workers, &a), "nothing to return before a takeover");
        send(&mut workers, &a, "early", "sent before the takeover");
        workers.live.get_mut(&a).unwrap().task_revision = 7;
        workers.report_seq = 7;
        workers.take_over(&all, &a, 1).unwrap();
        assert!(offered(&workers, &a) && !offered(&workers, &b));
        let viewer = workers.snapshot(&view_with(&scope, Permissions::none()));
        assert!(viewer["runs"].as_array().unwrap().iter().all(|r| r["canReturn"] == false));

        // Wrong revision, missing permission, other activation, other coordinator.
        assert!(workers.return_run(&all, &a, 1).is_err());
        assert!(workers.return_run(&host_view(&scope), &a, 2).is_err());
        assert!(workers.return_run(&HostView { activation_epoch: 7, ..all }, &a, 2).is_err());
        for gone in [None, Some(bind(false, 2)), Some(bind(true, 9))] {
            workers.coordinators.remove(&space);
            workers.coordinators.extend(gone.map(|c| (space.clone(), c)));
            assert!(!offered(&workers, &a));
            assert!(workers.return_run(&all, &a, 2).is_err());
        }

        workers.coordinators.insert(space.clone(), bind(true, 2));
        workers.return_run(&all, &a, 2).unwrap();
        assert!(!offered(&workers, &a));
        let run = &workers.live[&a];
        assert_eq!((run.revision, run.manual, run.task_revision), (3, false, 8));
        assert!(stoppable(run, &space, 5, 3));
        assert!(!stoppable(run, &space, 5, 1) && !stoppable(run, &space, 5, 2));
        assert!(run.inbox.list(&a).unwrap().iter().all(|m| m.withdrawn));
        send(&mut workers, &a, "new", "sent after the return");
        assert!(!workers.live[&a].inbox.list(&a).unwrap()[1].withdrawn);
        assert!(workers.return_run(&all, &a, 3).is_err());

        // A run that became manual on its own was never taken over.
        workers.live.get_mut(&b).unwrap().follow_tab(&model, 6);
        assert!(workers.live[&b].manual && !offered(&workers, &b));
    }

    #[test]
    fn waiting_counts_only_what_the_caller_may_decide() {
        use delegation::tests::{coordinator, propose_named, role_less_team, stop_for};
        let mut workers = Workers::default();
        let run = Live { coordinator: Some(2), ..live("space") };
        let mut c = coordinator(5, true, 2);
        for name in ["a", "b"] {
            propose_named(&mut c, &role_less_team(), name);
        }
        c.stops.insert("s".into(), stop_for("run", &run, clock() + 60_000));
        c.stops.insert("gone".into(), stop_for("exited", &run, clock() + 60_000));
        workers.live.insert("run".into(), run);
        workers.coordinators.insert("space".into(), c);
        let none = Permissions::none();
        let decide = none.allow(Permission::Assign).allow(Permission::Approve);
        let count = |w: &Workers, session, p| w.waiting("space", Some((session, p)));
        assert_eq!(workers.waiting("space", None), 3);
        assert_eq!(workers.waiting("other", None), 0);
        assert_eq!(count(&workers, "sess", decide.allow(Permission::Stop)), 3);
        assert_eq!(count(&workers, "sess", decide), 2);
        assert_eq!(count(&workers, "sess", none.allow(Permission::Assign)), 0);
        assert_eq!(count(&workers, "sess", none.allow(Permission::Stop)), 1);
        assert_eq!(count(&workers, "elsewhere", none.allow(Permission::Stop)), 0);
        workers.coordinators.get_mut("space").unwrap().live = false;
        assert_eq!(workers.waiting("space", None), 0);
    }

    #[test]
    fn artifact_confined_to_trusted_root() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("root");
        std::fs::create_dir(&root).unwrap();
        std::fs::write(root.join("report.md"), "ok").unwrap();
        std::fs::create_dir(root.join("sub")).unwrap();
        std::fs::write(root.join("sub/nested.txt"), "ok").unwrap();
        std::fs::write(dir.path().join("outside.md"), "no").unwrap();
        let root = root.to_str().unwrap();

        let resolved = resolve_in_root(root, "report.md").unwrap();
        assert!(resolved.ends_with("report.md"));
        assert!(resolved.starts_with(dunce::canonicalize(root).unwrap().to_str().unwrap()));
        assert!(resolve_in_root(root, "sub/nested.txt").is_ok());

        for escape in ["../outside.md", "/etc/passwd", "sub/../../outside.md", "missing.md"] {
            assert!(resolve_in_root(root, escape).is_err(), "{escape} must fail");
        }
        // A directory is not an artifact attachment.
        assert_eq!(resolve_in_root(root, "sub"), Err("permission_denied".into()));
    }

    fn message(root: &str, path: Option<&str>) -> mailbox::Message {
        mailbox::Message {
            sender: "user".into(),
            recipient: "run".into(),
            request_id: "req".into(),
            text: "t".into(),
            result: Some(mailbox::ResultRef {
                root: root.into(),
                path: path.map(str::to_owned),
            }),
            withdrawn: false,
        }
    }

    #[test]
    fn a_reported_file_is_checked_and_shown_only_as_a_path() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("root");
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::write(root.join("report.md"), "SECRET CONTENT").unwrap();
        std::fs::write(dir.path().join("outside.md"), "no").unwrap();
        let sized = |name: &str, len| {
            std::fs::File::create(root.join(name)).unwrap().set_len(len).unwrap();
        };
        sized("max.bin", MAX_RESULT_BYTES);
        sized("big.bin", MAX_RESULT_BYTES + 1);
        let path = root.to_str().unwrap();
        assert!(result_file(path, "max.bin").is_ok());
        assert_eq!(result_file(path, "big.bin").unwrap_err(), "too_large");
        for bad in ["../outside.md", "/etc/passwd", "sub", "missing.md"] {
            assert!(result_file(path, bad).is_err(), "{bad} must fail");
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("../outside.md", root.join("link.md")).unwrap();
            assert_eq!(result_file(path, "link.md").unwrap_err(), "permission_denied");
        }

        let mut workers = Workers::default();
        let mut run = live("space");
        run.set_report("done", Some(result_file(path, "report.md").unwrap()));
        workers.live.insert("r".into(), run);
        let scope = SpaceScope::new("boot", "space", "sess").unwrap();
        let shown = workers.snapshot(&host_view(&scope))["runs"][0].clone();
        assert_eq!(shown["artifact"], "report.md");
        assert!(!shown.to_string().contains("SECRET") && !shown.to_string().contains(path));
        // The file belongs to its report: the next report replaces both.
        workers.live.get_mut("r").unwrap().set_report("more", None);
        assert!(workers.snapshot(&host_view(&scope))["runs"][0].get("artifact").is_none());
    }

    #[test]
    fn the_login_path_is_captured_before_the_lock_for_coordinator_starts() {
        let parse = |action: Value| {
            serde_json::from_value::<Request>(json!({
                "spaceId":"s","activationEpoch":1,"bootId":"b","action":action
            }))
            .unwrap()
            .action
        };
        for action in [
            json!({"kind":"reserve","requestId":"r","members":[]}),
            json!({"kind":"approve","requestId":"r","approvalId":"a","members":[]}),
            json!({"kind":"startCoordinator","requestId":"r","provider":"claude","command":"claude","resume":false}),
        ] {
            assert!(captures_login_path(&parse(action.clone())), "{action}");
        }
        assert!(!captures_login_path(&parse(json!({"kind":"list"}))));
    }

    #[test]
    fn an_auto_start_owner_key_never_replaces_a_persons_open_review() {
        let person = Caller::Desktop("main".into());
        let auto = ticket_owner(&person, Some("auto-session-1"));
        assert_ne!(auto, ticket_owner(&person, None));
        let scope = SpaceScope::new("boot", "space", "sess").unwrap();
        let mut workers = Workers::default();
        let batch = reserve(&mut workers, &scope, "person", &["a"]).unwrap();
        let id = batch.approval_id.clone();
        workers.tickets.insert(
            id.clone(),
            Ticket { space: "space".into(), owner: "main".into(), batch, ..ticket() },
        );
        workers.void_reviews("space", |t| t.owner == auto && t.key != "auto");
        assert!(workers.tickets.contains_key(&id));
        workers.void_reviews("space", |t| t.owner == "main" && t.key != "next");
        assert!(!workers.tickets.contains_key(&id));
    }

    #[test]
    fn browser_rights_refuse_missing_rights_and_a_revocation_ends_the_allowance() {
        use crate::modules::web_remote::devices::{Grant, OrchestrationGrant};
        use crate::modules::web_remote::WebRemoteState;
        let mut model = Workspace::new();
        model
            .apply(
                WorkspaceCommand::CreateSpace {
                    name: "A".into(),
                    root: None,
                    env: WorkspaceEnv::Local,
                },
                1.,
            )
            .unwrap();
        let meta = model.spaces()[0].meta.clone();
        let web = WebRemoteState::default();
        let devices = web.devices();
        let (device, _) = devices.add_with_grant_and_spaces(
            "browser",
            Grant::ALL,
            [meta.id.clone()].into(),
        );
        let epoch = devices.inventory()[0].grant_epoch;
        devices
            .set_orchestration_grant(
                &device.id,
                epoch,
                &meta.id,
                OrchestrationGrant {
                    view: true,
                    approve: true,
                    ..Default::default()
                },
            )
            .unwrap();
        let scope = AccessScope {
            device_id: device.id.clone(),
            tab: String::new(),
            session_id: "session".into(),
            document_id: "document".into(),
            grant_epoch: devices.inventory()[0].grant_epoch,
            space_ids: [meta.id.clone()].into(),
        };
        let approve_only = browser_rights(&devices, &scope, &meta).unwrap();
        assert!(approve_only.allows(Permission::Approve));
        assert!(!approve_only.allows(Permission::Assign));
        assert!(!allow::may_allow(approve_only), "approve without assign cannot allow");
        let manage_assign = Permissions::none()
            .allow(Permission::Assign)
            .allow(Permission::Approve);
        assert!(!allow::may_set_approval(false, manage_assign));
        assert!(!allow::may_set_approval(true, Permissions::none().allow(Permission::Assign)));
        assert!(!allow::may_set_approval(true, Permissions::none().allow(Permission::Approve)));
        assert!(allow::may_set_approval(true, manage_assign));

        let epoch = devices.inventory()[0].grant_epoch;
        devices
            .set_orchestration_grant(
                &device.id,
                epoch,
                &meta.id,
                OrchestrationGrant {
                    view: true,
                    approve: true,
                    assign: true,
                    ..Default::default()
                },
            )
            .unwrap();
        let scope = AccessScope {
            grant_epoch: devices.inventory()[0].grant_epoch,
            ..scope
        };
        let rights = browser_rights(&devices, &scope, &meta).unwrap();
        assert!(allow::may_allow(rights));
        let settings = terax_state::settings::Settings::default();
        let provider = "claude";
        let allowance = allow::Allowance {
            id: 7,
            providers: vec![(
                provider.to_owned(),
                allow::provider_key(&settings, provider).unwrap(),
            )],
            team_revision: 0,
            root: String::new(),
            at_once: 3,
            total: 10,
            used: 0,
            active: 0,
            caller: allow::CallerProof::Browser(scope.clone()),
            session: fingerprint((
                "browser",
                &scope.device_id,
                &scope.session_id,
                &scope.document_id,
                scope.grant_epoch,
            ))
            .unwrap(),
            rights,
        };
        let team = Team::default();
        let verify = |proof: &allow::CallerProof, meta: &SpaceMeta| match proof {
            allow::CallerProof::Browser(scope) => {
                let rights = browser_rights(&devices, scope, meta)?;
                let session = fingerprint((
                    "browser",
                    &scope.device_id,
                    &scope.session_id,
                    &scope.document_id,
                    scope.grant_epoch,
                ))?;
                Ok((session, rights))
            }
            _ => Err("not a browser".to_owned()),
        };
        assert!(allowance
            .check(&meta, &team, &settings, "", &verify)
            .is_ok());
        assert!(devices.revoke(&device.id));
        assert_eq!(
            allowance
                .check(&meta, &team, &settings, "", &verify)
                .err()
                .as_deref(),
            Some("caller")
        );
    }

    #[test]
    fn artifact_authorized_only_for_current_root_and_exact_path() {
        let artifact_authorized = |messages: &[mailbox::Message], base: &str, path: &str| {
            super::artifact_authorized(messages.iter().filter_map(|m| m.result.as_ref()), base, path)
        };
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("root");
        let other = dir.path().join("other");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        let root = root.to_str().unwrap();
        let other = other.to_str().unwrap();

        assert!(artifact_authorized(&[message(root, Some("report.md"))], root, "report.md"));
        // Root must resolve to the same directory as the worker's current root.
        assert!(!artifact_authorized(&[message(other, Some("report.md"))], root, "report.md"));
        // Path must match exactly, not by traversal.
        assert!(!artifact_authorized(&[message(root, Some("report.md"))], root, "../report.md"));
        assert!(!artifact_authorized(&[message(root, None)], root, "report.md"));
        assert!(!artifact_authorized(&[], root, "report.md"));
    }
}
