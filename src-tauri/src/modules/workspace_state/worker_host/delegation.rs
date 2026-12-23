use super::super::worker_request::{shown, Member, WORKER_SCOPE};
use super::super::{team_store, worker_roles::Team};
use super::*;
use crate::modules::pty::PaneTarget;
use crate::modules::{agent_adapters::check_model, agent_command, agent_resume};
use terax_state::settings::Settings;

/// How long a proposal waits, and then again its review.
pub(super) const PROPOSAL_TTL_MS: u64 = 10 * 60 * 1000;

pub(super) struct Proposal {
    digest: String,
    /// Settings revision it was made under; any later save cancels it.
    revision: u32,
    until: u64,
    member: Option<Member>,
}
impl Proposal {
    fn current(&self, team: &Team, now: u64) -> bool {
        self.revision == team.revision && self.until > now
    }
}
pub(super) struct Stop {
    pub(super) run: String,
    name: String,
    revision: u64,
    pub(super) until: u64,
}
impl Stop {
    pub(super) fn matches(&self, r: &Live, session: &str, pty: u32) -> bool {
        r.owner_session == session
            && r.coordinator == Some(pty)
            && !r.hidden
            && !r.manual
            && r.name == self.name
            && r.revision == self.revision
    }
}
pub(super) struct Coordinator {
    pub(super) stops: HashMap<String, Stop>,
    pub(super) pane: u32,
    pub(super) pty: u32,
    pub(super) tab: u32,
    pub(super) epoch: u32,
    pub(super) proposals: HashMap<String, Proposal>,
    /// requestId id -> fingerprint of the request a person declined.
    pub(super) declined: HashMap<String, String>,
    /// The bound terminal still runs, visible, in its Space and activation.
    pub(super) live: bool,
    /// The coordinator's tab name; only shown while `live`.
    pub(super) name: String,
    pub(super) provider: Option<String>,
    pub(super) model: Option<String>,
    pub(super) started_at: u64,
    /// Bound by hand rather than started by Terax.
    pub(super) by_hand: bool,
    pub(super) talk: continuation::Talk,
    /// Start text for an agent that takes none, until someone pastes it.
    pub(super) paste: Option<String>,
}
impl Coordinator {
    /// Orchestration is still the activation this binding was made under. Saving
    /// team settings keeps the binding; proposals carry their own revision.
    fn settings_current(&self, meta: &SpaceMeta, team: &Team) -> bool {
        let pref = meta.orchestration.unwrap_or_default();
        pref.enabled
            && team.mcp
            && pref.activation_epoch == self.epoch
    }
    /// All checks that do not need the app state.
    pub(super) fn eligible(&self, meta: &SpaceMeta, team: &Team, attached: bool) -> bool {
        self.live
            && !self.talk.ended()
            && self.settings_current(meta, team)
            && attached
    }
    pub(super) fn valid(
        &self,
        app: &AppHandle,
        model: &Workspace,
        meta: &SpaceMeta,
        team: &Team,
    ) -> bool {
        self.eligible(meta, team, self.attached(app, model, meta))
    }
    fn attached(&self, app: &AppHandle, model: &Workspace, meta: &SpaceMeta) -> bool {
        terminal_leaf(model, self.tab, self.pane)
            .is_some_and(|(t, m)| !t.private && m.id == meta.id && m.env.is_local())
            && app
                .state::<PtyState>()
                .pane_target(self.pane, Some(self.pty))
                .is_some_and(|t| t.owner.as_ref() == meta.terminal_window())
    }
    /// Follow the bound tab and drop what has expired.
    pub(super) fn refresh(&mut self, app: &AppHandle, model: &Workspace, view: &HostView) {
        let space = model.spaces().iter().find(|s| s.meta.id == view.scope.space_id);
        self.live = u64::from(self.epoch) == view.activation_epoch
            && !self.talk.ended()
            && space.is_some_and(|s| self.attached(app, model, &s.meta));
        if let Some(tab) = space.and_then(|s| s.tabs.iter().find(|t| t.id == self.tab)) {
            self.name.clone_from(&tab.title);
        }
        self.expire(view.now_ms);
    }
    pub(super) fn expire(&mut self, now: u64) {
        self.proposals.retain(|_, p| p.until > now);
        self.stops.retain(|_, s| s.until > now);
    }
    /// When the next waiting decision expires.
    pub(super) fn next_expiry(&self) -> Option<u64> {
        let open = self.proposals.values().filter(|p| p.member.is_some()).map(|p| p.until);
        open.chain(self.stops.values().map(|s| s.until)).min()
    }
    pub(super) fn open_proposals(&self) -> usize {
        self.proposals.values().filter(|p| p.member.is_some()).count()
    }
    /// What the panel lists from this binding.
    pub(super) fn listed(&self) -> impl serde::Serialize + '_ {
        let mut proposals: Vec<_> = self
            .proposals
            .iter()
            .filter(|(_, p)| p.member.is_some())
            .map(|(id, _)| id)
            .collect();
        proposals.sort();
        let mut stops: Vec<_> = self.stops.keys().collect();
        stops.sort();
        (
            self.pane,
            self.pty,
            self.tab,
            &self.name,
            proposals,
            stops,
            self.live,
            self.by_hand,
            &self.provider,
            &self.model,
            self.started_at,
            self.paste.is_some(),
            self.talk.has_session(),
        )
    }
    pub(super) fn cancel_proposals(&mut self) {
        self.proposals.clear();
    }
    /// An authenticated hook event in the coordinator's terminal identifies
    /// its provider when it was bound by hand and keeps its session.
    pub(super) fn session_seen(&mut self, pane: u32, pty: u32, agent: &str, id: &str) {
        if self.pane != pane || self.pty != pty {
            return;
        }
        if self.provider.is_none() {
            self.provider = Some(agent.to_owned());
        }
        if self.provider.as_deref() == Some(agent) {
            self.talk.seen(id);
        }
    }
    /// Oldest first, so "the first three" is the same set on every list.
    pub(super) fn pending(&self, team: &Team, settings: &Settings, now: u64) -> Vec<Value> {
        let mut open: Vec<_> = self
            .proposals
            .iter()
            .filter(|(_, p)| p.current(team, now) && p.member.is_some())
            .collect();
        open.sort_by_key(|(id, p)| (p.until, *id));
        open.into_iter()
            .filter_map(|(id, p)| {
                let member = with_command(p.member.as_ref()?, settings);
                Some(json!({"id":id,"member":member}))
            })
            .collect()
    }
    /// All or nothing: every id is checked before the first one is taken.
    pub(super) fn claim(
        &mut self,
        ids: &[String],
        team: &Team,
        now: u64,
    ) -> Result<Vec<Member>, String> {
        let distinct: std::collections::HashSet<_> = ids.iter().collect();
        if !(1..=MAX_BATCH_MEMBERS).contains(&ids.len()) || distinct.len() != ids.len() {
            return Err("invalid_params".into());
        }
        let members = ids
            .iter()
            .map(|id| {
                let proposal = self
                    .proposals
                    .get(id)
                    .filter(|p| p.current(team, now))
                    .ok_or("expired")?;
                proposal.member.clone().ok_or("already claimed")
            })
            .collect::<Result<Vec<_>, _>>()?;
        for id in ids {
            if let Some(p) = self.proposals.get_mut(id) {
                p.member = None;
            }
        }
        Ok(members)
    }
    pub(super) fn decline(
        &mut self,
        ids: &[String],
        team: &Team,
        now: u64,
        permissions: Permissions,
    ) -> Result<(), String> {
        if !permissions.allows(Permission::Assign)
            || !permissions.allows(Permission::Approve)
        {
            return Err("permission denied".into());
        }
        let distinct: std::collections::HashSet<_> = ids.iter().collect();
        if !(1..=MAX_BATCH_MEMBERS).contains(&ids.len()) || distinct.len() != ids.len() {
            return Err("invalid_params".into());
        }
        let mut taken = Vec::new();
        for id in ids {
            let proposal = self
                .proposals
                .get(id)
                .filter(|p| p.current(team, now))
                .ok_or("expired")?;
            proposal.member.as_ref().ok_or("already claimed")?;
            taken.push((id.clone(), proposal.digest.clone()));
        }
        if self.declined.len() + taken.len() > 64 {
            self.declined.clear();
        }
        for (id, digest) in taken {
            self.proposals.remove(&id);
            self.declined.insert(id, digest);
        }
        Ok(())
    }
    pub(super) fn propose(
        &mut self,
        request: &Value,
        team: &Team,
        settings: &Settings,
    ) -> Result<Value, String> {
        let role = match request["role"].as_str() {
            Some(id) => Some(team.roles.iter().find(|r| r.id == id).ok_or("unknown_role")?),
            None => None,
        };
        let provider = request["provider"]
            .as_str()
            .or(role.map(|r| r.provider.as_str()))
            .ok_or("invalid_params")?;
        let id = fingerprint((&request["requestId"], self.pty, self.epoch))?;
        let mut member = Member {
            provider: provider.to_string(),
            title: request["title"].as_str().map(str::to_owned),
            model: request["model"].as_str().map(str::to_owned),
            role: role.map(|r| r.id.clone()),
            tab_name: request["name"]
                .as_str()
                .ok_or("invalid_params")?
                .to_string(),
            brief: request["brief"]
                .as_str()
                .ok_or("invalid_params")?
                .to_string(),
            origin: request["origin"].as_str().map(str::to_owned),
            ..Default::default()
        };
        member.title = Some(super::super::worker_request::resolve_title(
            member.title.as_deref(),
            &member.brief,
        )?);
        let mut normalized = request.clone();
        if let Some(object) = normalized.as_object_mut() {
            object.insert("title".into(), json!(member.title));
        }
        let digest = fingerprint(&normalized)?;
        let now = clock();
        self.proposals.retain(|_, p| p.current(team, now));
        if let Some(old) = self.declined.get(&id) {
            if *old != digest {
                return Err("request_conflict".into());
            }
            return Ok(json!({"proposalId":id,"status":"declined"}));
        }
        if let Some(old) = self.proposals.get(&id) {
            if old.digest != digest {
                return Err("request_conflict".into());
            }
            return Ok(
                json!({"proposalId":id,"status":if old.member.is_some(){"pending_review"}else{"claimed"}}),
            );
        }
        if self.proposals.len() >= 16 {
            return Err("queue_full".into());
        }
        team_store::compose(team, std::slice::from_ref(&member))?;
        let agent = agent_command::resolve(settings, &member.provider, WORKER_SCOPE)
            .map_err(|e| e.code())?;
        check_model(&agent, member.model.as_deref()).map_err(|e| e.to_string())?;
        self.proposals.insert(
            id.clone(),
            Proposal {
                digest,
                revision: team.revision,
                until: now + PROPOSAL_TTL_MS,
                member: Some(member),
            },
        );
        Ok(json!({"proposalId":id,"status":"pending_review"}))
    }
}

/// Without a command the agent is gone or unsupported; the review says which.
pub(super) fn with_command(member: &Member, settings: &Settings) -> Value {
    let agent = agent_command::resolve(settings, &member.provider, WORKER_SCOPE).ok();
    shown(member, agent.as_ref().map(|a| a.command.as_str()))
}

pub(super) fn bind(
    model: &Workspace,
    meta: &SpaceMeta,
    pane: u32,
    target: &PaneTarget,
    host: &Workers,
) -> Result<Coordinator, String> {
    let tab = resolve_control_context(model, Some(pane))
        .filter(|c| c.source == "caller" && c.space_id == meta.id)
        .and_then(|c| c.tab_id)
        .ok_or("no_context")?;
    if !meta.env.is_local()
        || model.is_remote_preserved(&meta.id)
        || host.live.values().any(|r| r.pty == target.pty_id)
        || target.owner.as_ref() != meta.terminal_window()
        || terminal_leaf(model, tab, pane).is_none_or(|(t, _)| t.private)
    {
        return Err("ineligible terminal".into());
    }
    let name = model
        .spaces()
        .iter()
        .find(|s| s.meta.id == meta.id)
        .and_then(|s| s.tabs.iter().find(|t| t.id == tab))
        .map(|t| t.title.clone())
        .unwrap_or_default();
    let root = meta.root.clone().unwrap_or_default();
    let mut talk = continuation::Talk::new(&root, Default::default());
    let mut provider = None;
    if let Some(reference) = super::super::leaf_ref_in(model, target.pty_id) {
        provider = Some(reference.agent.clone());
        if agent_resume::valid_session_id(&reference.session_id) {
            talk.seen(&reference.session_id);
        }
    }
    Ok(Coordinator {
        pane,
        pty: target.pty_id,
        tab,
        epoch: meta.orchestration.unwrap_or_default().activation_epoch,
        proposals: HashMap::new(),
        declined: HashMap::new(),
        stops: HashMap::new(),
        live: true,
        name,
        provider,
        model: None,
        started_at: clock(),
        by_hand: true,
        talk,
        paste: None,
    })
}

pub(super) fn skills(team: &Team, m: &Member) -> Vec<String> {
    let mut ids = Vec::new();
    let role = team.roles.iter().find(|r| Some(&r.id) == m.role.as_ref());
    for id in team
        .shared
        .iter()
        .chain(role.into_iter().flat_map(|r| &r.skills))
        .chain(&m.skills)
        .chain(&m.task_skills)
    {
        if !ids.contains(id) {
            ids.push(id.clone())
        }
    }
    ids
}

/// The next task reuses what the owner approved for this run, role or not.
fn follow_up(run: &continuation::Past, op: &str, args: &Value) -> Value {
    let mut request = args.clone();
    request["role"] = json!(run.role);
    request["provider"] = json!(run.provider);
    request["model"] = json!(run.model);
    const SUFFIX: &str = "-next";
    let mut end = run.name.len().min(MAX_TAB_NAME_BYTES - SUFFIX.len());
    while !run.name.is_char_boundary(end) {
        end -= 1;
    }
    request["name"] = json!(format!("{}{SUFFIX}", &run.name[..end]));
    request["operation"] = json!(op);
    request["origin"] = json!(run.run);
    request
}

fn public_run(id: &str, run: &Live) -> Value {
    let mut value = json!({"runId":id,"name":run.name,"title":run.title,
        "provider":run.provider,"revision":run.task_revision,"report":run.report,
        "complete":run.complete,"status":run_status(run),"child":true,
        "startedAt":run.started_at,"updatedAt":run.updated_at,
        "conversation":conversation(run.continued)});
    if let Some(model) = &run.model {
        value["model"] = json!(model);
    }
    if let Some(result) = &run.artifact {
        value["artifact"] = json!(result.path);
    }
    value
}

fn read_skill(team: &Team, id: &Value, allowed: &[String]) -> Result<Value, String> {
    team.skills
        .iter()
        .find(|s| s.id == *id && allowed.contains(&s.id))
        .map(|s| json!(s))
        .ok_or("permission_denied".into())
}

pub(crate) fn public_agent(
    app: &AppHandle,
    pane: u32,
    pty: u32,
    op: &str,
    args: &Value,
) -> Result<Value, String> {
    // A proposal leads to a review: capture the login PATH before any lock.
    if matches!(op, "agent_spawn" | "agent_assign" | "task_create") {
        crate::modules::lsp::login_path();
    }
    let result = app
        .state::<WorkspaceService>()
        .with_session(|s| dispatch_scoped(s, app, pane, pty, op, args));
    let writes = app
        .state::<Mutex<Workers>>()
        .lock()
        .map(|mut host| host.take_task_writes())
        .unwrap_or_default();
    tasks::flush(writes);
    if !op.is_empty() {
        panel_topic::sync(app, None);
    }
    result
}

fn dispatch_scoped(
    s: &super::super::Session,
    app: &AppHandle,
    pane: u32,
    pty: u32,
    op: &str,
    args: &Value,
) -> Result<Value, String> {
    let model = &s.model;
    let ctx = resolve_control_context(model, Some(pane))
        .filter(|c| c.source == "caller")
        .ok_or("no_context")?;
    let (t, meta) =
        terminal_leaf(model, ctx.tab_id.ok_or("no_context")?, pane).ok_or("no_context")?;
    let pref = meta.orchestration.unwrap_or_default();
    let state = app.state::<PtyState>();
    if !pref.enabled
        || t.private
        || !meta.env.is_local()
        || model.is_remote_preserved(&meta.id)
        || state
            .pane_target(pane, Some(pty))
            .is_none_or(|p| p.owner.as_ref() != meta.terminal_window())
    {
        return Err("no_context".into());
    }
    let team = team_store::load(&team_store::path(
        &s.path,
        &meta.id,
        meta.root.as_deref().ok_or("no_context")?,
    )?)?;
    if !team.mcp {
        return Err("permission_denied".into());
    }
    let registry = app.state::<Mutex<Workers>>();
    let mut host = registry.lock().map_err(|_| "unavailable")?;
    let tasks_path = super::super::team_store::tasks_path(
        &s.path,
        &meta.id,
        meta.root.as_deref().ok_or("no_context")?,
    )?;
    host.tasks.ensure(&meta.id, tasks_path);
    let Workers {
        live,
        tasks,
        exited,
        coordinators,
        report_seq,
        ..
    } = &mut *host;
    let current = |r: &Live| {
        r.space == meta.id
            && !r.manual
            && !r.hidden
            && r.epoch == u64::from(pref.activation_epoch)
            && state.pane_target(r.pane, Some(r.pty)).is_some()
            && terminal_leaf(model, r.tab, r.pane)
                .is_some_and(|(t, m)| !t.private && m.id == meta.id)
    };
    if let Some((run_id, run)) = live
        .iter_mut()
        .find(|(_, r)| r.pty == pty && r.pane == pane && current(r))
    {
        if run.complete {
            return Err("stale_context".into());
        }
        return match op {
            "" => Ok(json!([
                "skill_list",
                "skill_read",
                "task_report",
                "task_inbox"
            ])),
            "task_inbox" => {
                let messages = run.inbox.list(run_id).map_err(|e| e.code())?;
                let mut page = Vec::new();
                let mut size = 0;
                for m in messages.into_iter().rev().filter(|m| !m.withdrawn) {
                    let value = json!({"requestId":m.request_id,"message":m.text,"artifact":m.result.and_then(|r|r.path)});
                    size += value.to_string().len();
                    if size > 24000 {
                        break;
                    }
                    page.push(value);
                }
                page.reverse();
                Ok(json!(page))
            }
            "skill_list" => Ok(json!(run
                .skills
                .iter()
                .filter(|id| team.skills.iter().any(|s| s.id == **id))
                .collect::<Vec<_>>())),
            "skill_read" => read_skill(&team, &args["id"], &run.skills),
            "task_report" => {
                let message = args["message"].as_str().ok_or("invalid_params")?;
                let root = meta.root.as_deref().ok_or("no_context")?;
                let file = args["artifact"].as_str().map(|f| result_file(root, f)).transpose()?;
                let state = args["state"].as_str().unwrap_or("progress");
                if !matches!(state, "progress" | "question" | "failed") {
                    return Err("invalid_params".into());
                }
                run.set_report_state(message, file, (state != "progress").then_some(state));
                // A name can move to another tab after a report. The approval
                // revision must not match a different worker's report.
                *report_seq = report_seq.checked_add(1).ok_or("revision_overflow")?;
                run.task_revision = *report_seq;
                tasks.touch(&meta.id);
                Ok(json!({"status":run_status(run)}))
            }
            _ => Err("permission_denied".into()),
        };
    }
    let c = coordinators
        .get_mut(&meta.id)
        .filter(|c| c.pane == pane && c.pty == pty && c.valid(app, model, meta, &team))
        .ok_or("permission_denied")?;
    let ids = &team.shared;
    let mut runs = Vec::new();
    for (id, run) in live
        .iter_mut()
        .filter(|(_, r)| current(r) && r.coordinator == Some(pty))
    {
        if let Some(tab) = model
            .spaces()
            .iter()
            .find(|s| s.meta.id == meta.id)
            .and_then(|s| s.tabs.iter().find(|t| t.id == run.tab))
        {
            run.name.clone_from(&tab.title);
        }
        runs.push(public_run(id, run));
    }
    match op {
        "" => Ok(json!([
            "agent_list",
            "agent_status",
            "agent_spawn",
            "agent_stop",
            "task_create",
            "task_send",
            "task_artifact",
            "agent_assign",
            "role_list",
            "skill_list",
            "skill_read",
            "task_complete"
        ])),
        "role_list" => Ok(json!(team
            .roles
            .iter()
            .map(|r| json!({"id":r.id,"provider":r.provider}))
            .collect::<Vec<_>>())),
        "skill_list" => Ok(json!(ids)),
        "skill_read" => read_skill(&team, &args["id"], ids),
        "agent_list" => Ok(json!(runs)),
        "task_send" | "task_artifact" => {
            let key = args["id"].as_str().ok_or("invalid_params")?;
            let run = live
                .get_mut(key)
                .filter(|r| current(r) && !r.complete && r.coordinator == Some(pty))
                .ok_or("not_found")?;
            let artifact = args["artifact"].as_str();
            let root = meta.root.as_deref().ok_or("no_context")?;
            if let Some(path) = artifact {
                confine_to_root(root, path)?;
            }
            run.inbox
                .send(
                    "coordinator",
                    key,
                    args["requestId"].as_str().ok_or("invalid_params")?,
                    args["message"].as_str().ok_or("invalid_params")?,
                    artifact.map(|_| root),
                    artifact,
                )
                .map_err(|e| e.code())?;
            Ok(json!({"status":"delivered","runId":key}))
        }
        "agent_spawn" => c.propose(args, &team, &agent_settings(app)),
        "task_create" | "agent_assign" => {
            let named = |p: &continuation::Past| {
                p.space == meta.id
                    && p.epoch == u64::from(pref.activation_epoch)
                    && p.coordinator == Some(pty)
                    && args["name"] == p.name
            };
            // A process that has just exited may not be recorded yet.
            let gone = |r: &Live| state.pane_target(r.pane, Some(r.pty)).is_none();
            let mut found: Vec<_> = live
                .iter()
                .filter(|(_, r)| current(r) || gone(r))
                .filter_map(|(id, r)| continuation::Past::of(id, r))
                .filter(|p| named(p))
                .collect();
            if found.is_empty() {
                found.extend(exited.iter().filter(|p| named(p)).cloned());
            }
            let past = found.pop().ok_or("not_found")?;
            if !found.is_empty() {
                return Err("ambiguous_name".into());
            }
            let settings = agent_settings(app);
            let root = meta.root.as_deref().unwrap_or_default();
            let mut result = c.propose(&follow_up(&past, op, args), &team, &settings)?;
            result["delivery"] = json!("new_run_requires_review");
            result["conversation"] = json!(conversation(past.continues(&settings, model, root)));
            Ok(result)
        }
        "agent_status" | "task_complete" | "agent_stop" => {
            let mut matching = runs.iter().filter(|r| r["name"] == args["name"]);
            let item = matching.next().ok_or("not_found")?;
            if matching.next().is_some() {
                return Err("ambiguous_name".into());
            }
            if op == "agent_status" {
                return Ok(item.clone());
            }
            let r = live
                .get_mut(item["runId"].as_str().ok_or("not_found")?)
                .ok_or("not_found")?;
            if op == "agent_stop" {
                let key =
                    fingerprint((&args["requestId"], pty, c.epoch, &item["runId"], r.revision))?;
                let now = clock();
                c.stops.retain(|_, v| v.until > now);
                if let Some(old) = c.stops.get(&key) {
                    if old.run != item["runId"] || old.name != r.name {
                        return Err("request_conflict".into());
                    }
                } else {
                    if c.stops.len() >= 16 {
                        return Err("queue_full".into());
                    }
                    c.stops.insert(
                        key.clone(),
                        Stop {
                            run: item["runId"].as_str().ok_or("not_found")?.into(),
                            name: r.name.clone(),
                            revision: r.revision,
                            until: now + 60000,
                        },
                    );
                }
                return Ok(json!({"status":"pending_confirmation","id":key}));
            }
            if item["revision"] != args["revision"] || r.report.is_none() || r.complete {
                return Err("stale_context".into());
            }
            r.complete = true;
            r.updated_at = clock();
            tasks.touch(&meta.id);

            Ok(json!({"status":"complete"}))
        }
        _ => Err("unsupported".into()),
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::super::super::worker_roles::{Role, Skill};
    use super::*;

    #[test]
    fn declining_needs_rights_and_a_declined_request_answers_declined() {
        let team = role_less_team();
        let mut c = bound(&model_on());
        let args = json!({"name":"qa","provider":"claude","brief":"one","requestId":"req"});
        let first = c.propose(&args, &team, &Settings::default()).unwrap();
        let id = first["proposalId"].as_str().unwrap().to_owned();
        let now = clock();
        assert_eq!(
            c.decline(std::slice::from_ref(&id), &team, now, Permissions::none()).err().as_deref(),
            Some("permission denied")
        );
        assert_eq!(c.pending(&team, &Settings::default(), now).len(), 1);
        let allowed = Permissions::none().allow(Permission::Assign).allow(Permission::Approve);
        c.decline(std::slice::from_ref(&id), &team, now, allowed).unwrap();
        assert_eq!(c.pending(&team, &Settings::default(), now).len(), 0);
        assert_eq!(
            c.propose(&args, &team, &Settings::default()).unwrap(),
            json!({"proposalId":id,"status":"declined"})
        );
        for changed in [
            json!({"name":"qa","provider":"claude","brief":"one","requestId":"req","title":"Other"}),
            json!({"name":"qa","provider":"claude","brief":"two","requestId":"req"}),
        ] {
            assert_eq!(
                c.propose(&changed, &team, &Settings::default()).unwrap_err(),
                "request_conflict"
            );
        }
    }

    #[test]
    fn a_title_is_defaulted_from_the_brief_and_part_of_the_proposal() {
        let team = role_less_team();
        let mut c = bound(&model_on());
        let args = json!({"name":"qa","provider":"claude","brief":"first line\nsecond","requestId":"r"});
        let id = c.propose(&args, &team, &Settings::default()).unwrap()["proposalId"]
            .as_str()
            .unwrap()
            .to_owned();
        let member = c.claim(&[id], &team, clock()).unwrap().remove(0);
        assert_eq!(member.title.as_deref(), Some("first line"));
        assert!(member.brief.contains("first line"));

        let mut other = bound(&model_on());
        let mut titled = json!({"name":"qa","provider":"claude","brief":"b","requestId":"r","title":"One"});
        other.propose(&titled, &team, &Settings::default()).unwrap();
        titled["title"] = json!("Two");
        assert_eq!(
            other.propose(&titled, &team, &Settings::default()).unwrap_err(),
            "request_conflict"
        );
    }

    #[test]
    fn retries_never_recreate_claimed_drafts() {
        let mut c = coordinator(4, true, 2);
        let team = Team {
            roles: vec![Role {
                id: "review".into(),
                provider: "codex".into(),
                ..Default::default()
            }],
            ..Default::default()
        };
        let mut args = json!({"name":"qa","role":"review","brief":"test","requestId":"one"});
        let first = c.propose(&args, &team, &Settings::default()).unwrap();
        assert_eq!(first, c.propose(&args, &team, &Settings::default()).unwrap());
        let key = first["proposalId"].as_str().unwrap().to_owned();
        assert_eq!(c.claim(&[key], &team, clock()).unwrap()[0].provider, "codex");
        assert_eq!(c.propose(&args, &team, &Settings::default()).unwrap()["status"], "claimed");
        args["brief"] = json!("different");
        assert_eq!(c.propose(&args, &team, &Settings::default()).unwrap_err(), "request_conflict");
    }
    #[test]
    fn role_skill_visibility_is_assignment_scoped() {
        let team = Team {
            skills: vec![Skill {
                id: "restricted".into(),
                text: "content".into(),
            }],
            roles: vec![Role {
                id: "review".into(),
                provider: "codex".into(),
                skills: vec!["restricted".into()],
                ..Default::default()
            }],
            ..Default::default()
        };
        let id = json!("restricted");
        assert!(read_skill(&team, &id, &skills(&team, &Member::default())).is_err());
        assert!(read_skill(
            &team,
            &id,
            &skills(
                &team,
                &Member {
                    role: Some("review".into()),
                    ..Default::default()
                }
            )
        )
        .is_ok());
    }

    fn saved_team(path: &std::path::Path) -> Team {
        team_store::save(
            path,
            Team {
                mcp: true,
                skills: vec![Skill { id: "lint".into(), text: "run lint".into() }],
                roles: vec![Role {
                    id: "review".into(),
                    provider: "codex".into(),
                    instructions: "review code".into(),
                    skills: vec!["lint".into()],
                }],
                ..Default::default()
            },
        )
        .unwrap()
    }

    pub(in super::super) fn coordinator(epoch: u32, live: bool, pty: u32) -> Coordinator {
        Coordinator {
            pane: 1,
            pty,
            tab: 3,
            epoch,
            proposals: HashMap::new(),
            declined: HashMap::new(),
            stops: HashMap::new(),
            live,
            name: "lead".into(),
            provider: None,
            model: None,
            started_at: 0,
            by_hand: false,
            talk: Default::default(),
            paste: None,
        }
    }

    fn bound(model: &Workspace) -> Coordinator {
        coordinator(model.spaces()[0].meta.orchestration.unwrap().activation_epoch, true, 2)
    }

    fn toggle(model: &mut Workspace, enabled: bool) {
        let meta = &model.spaces()[0].meta;
        let (space_id, now) = (meta.id.clone(), meta.orchestration.unwrap_or_default());
        model
            .apply(
                WorkspaceCommand::SetOrchestration {
                    space_id,
                    enabled,
                    expected_revision: now.revision,
                    activation_epoch: now.activation_epoch,
                },
                2.0,
            )
            .unwrap();
    }

    fn model_on() -> Workspace {
        let mut model = Workspace::new();
        model
            .apply(
                WorkspaceCommand::CreateSpace {
                    name: "A".into(),
                    root: None,
                    env: WorkspaceEnv::Local,
                },
                1.0,
            )
            .unwrap();
        toggle(&mut model, true);
        model
    }

    #[test]
    fn off_and_on_again_never_revives_a_coordinator_binding() {
        let dir = tempfile::tempdir().unwrap();
        let team = saved_team(&dir.path().join("team.json"));
        let mut model = model_on();
        let old = bound(&model);
        assert!(old.settings_current(&model.spaces()[0].meta, &team));
        toggle(&mut model, false);
        assert!(!old.settings_current(&model.spaces()[0].meta, &team));
        toggle(&mut model, true);
        assert!(!old.settings_current(&model.spaces()[0].meta, &team));
        assert!(bound(&model).settings_current(&model.spaces()[0].meta, &team));
    }

    #[test]
    fn role_edit_or_skill_removal_invalidates_older_proposals() {
        let edits: [fn(&mut Team); 2] = [
            |team| team.roles[0].instructions = "review tests".into(),
            |team| {
                team.roles[0].skills.clear();
                team.skills.clear();
            },
        ];
        for edit in edits {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("team.json");
            let team = saved_team(&path);
            let model = model_on();
            let meta = &model.spaces()[0].meta;
            let mut old = bound(&model);
            let args = json!({"name":"qa","role":"review","brief":"test","requestId":"one"});
            let id = old.propose(&args, &team, &Settings::default()).unwrap()["proposalId"].clone();
            let ids = [id.as_str().unwrap().to_owned()];
            assert_eq!(old.pending(&team, &Settings::default(), clock()).len(), 1);

            let mut changed = team.clone();
            edit(&mut changed);
            team_store::save(&path, changed).unwrap();
            let reloaded = team_store::load(&path).unwrap();
            assert_eq!(reloaded.revision, team.revision + 1);
            // The coordinator stays bound; only what it asked for before is void.
            assert!(old.settings_current(meta, &reloaded));
            assert!(old.pending(&reloaded, &Settings::default(), clock()).is_empty());
            assert_eq!(old.claim(&ids, &reloaded, clock()).err().as_deref(), Some("expired"));
        }
    }

    #[test]
    fn provider_change_keeps_the_role() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("team.json");
        let team = saved_team(&path);
        let model = model_on();
        let args = json!({"name":"qa","role":"review","brief":"test","requestId":"one"});
        let proposed = |team: &Team| {
            let mut c = bound(&model);
            let id = c.propose(&args, team, &Settings::default()).unwrap()["proposalId"].clone();
            c.claim(&[id.as_str().unwrap().into()], team, clock()).unwrap().remove(0)
        };
        let before = proposed(&team);

        let mut changed = team.clone();
        changed.roles[0].provider = "claude".into();
        let changed = team_store::save(&path, changed).unwrap();
        assert_eq!(
            changed.roles[0],
            Role { provider: "claude".into(), ..team.roles[0].clone() }
        );
        let after = proposed(&changed);
        assert_eq!((before.provider.as_str(), after.provider.as_str()), ("codex", "claude"));
        assert_eq!(before.role, after.role);
        assert_eq!(skills(&team, &before), skills(&changed, &after));
        assert_eq!(
            team_store::compose(&changed, &[before]).err().as_deref(),
            Some("provider_mismatch")
        );
    }

    pub(in super::super) fn role_less_team() -> Team {
        Team { mcp: true, ..Default::default() }
    }

    pub(in super::super) fn stop_for(run: &str, r: &Live, until: u64) -> Stop {
        Stop { run: run.into(), name: r.name.clone(), revision: r.revision, until }
    }

    pub(in super::super) fn propose_named(c: &mut Coordinator, team: &Team, name: &str) -> String {
        let args = json!({"name":name,"provider":"claude","brief":"test","requestId":name});
        c.propose(&args, team, &Settings::default()).unwrap()["proposalId"].as_str().unwrap().into()
    }

    #[test]
    fn group_claim_is_all_or_nothing_and_keeps_the_requested_order() {
        let team = role_less_team();
        let mut c = bound(&model_on());
        let [a, b, d] = ["a", "b", "d"].map(|n| propose_named(&mut c, &team, n));
        let now = clock();
        for bad in [vec![], vec![a.clone(), a.clone()], vec![a.clone(); 4]] {
            assert_eq!(c.claim(&bad, &team, now).err().as_deref(), Some("invalid_params"));
        }
        let missing = [a.clone(), "gone".into()];
        assert_eq!(c.claim(&missing, &team, now).err().as_deref(), Some("expired"));
        assert_eq!(c.pending(&team, &Settings::default(), now).len(), 3);
        let names: Vec<_> = c
            .claim(&[b.clone(), a.clone()], &team, now)
            .unwrap()
            .into_iter()
            .map(|m| m.tab_name)
            .collect();
        assert_eq!(names, ["b", "a"]);
        let taken = [d.clone(), a];
        assert_eq!(c.claim(&taken, &team, now).err().as_deref(), Some("already claimed"));
        assert_eq!(c.pending(&team, &Settings::default(), now)[0]["id"], json!(d));
    }

    #[test]
    fn proposals_live_ten_minutes_and_the_queue_holds_sixteen() {
        let team = role_less_team();
        let mut c = bound(&model_on());
        let id = propose_named(&mut c, &team, "w0");
        let made = c.proposals[&id].until - PROPOSAL_TTL_MS;
        assert_eq!(PROPOSAL_TTL_MS, 600_000);
        assert_eq!(c.pending(&team, &Settings::default(), made + 599_999).len(), 1);
        assert!(c.claim(&[id], &team, made + 600_000).is_err());
        for i in 1..16 {
            propose_named(&mut c, &team, &format!("w{i}"));
        }
        let args = json!({"name":"x","provider":"claude","brief":"test","requestId":"x"});
        assert_eq!(c.propose(&args, &team, &Settings::default()).unwrap_err(), "queue_full");
    }

    #[test]
    fn a_running_worker_cannot_read_a_removed_skill() {
        let mut team = saved_team(&tempfile::tempdir().unwrap().path().join("team.json"));
        let member = Member { role: Some("review".into()), ..Default::default() };
        let granted = skills(&team, &member);
        let id = json!("lint");
        assert!(read_skill(&team, &id, &granted).is_ok());
        team.roles[0].skills.clear();
        team.skills.clear();
        assert_eq!(read_skill(&team, &id, &granted).unwrap_err(), "permission_denied");
    }

    #[test]
    fn a_role_is_optional_but_must_match_a_named_provider_and_allowed_model() {
        let mut team = saved_team(&tempfile::tempdir().unwrap().path().join("team.json"));
        team.models = vec![super::super::super::worker_roles::AllowedModel {
            provider: "codex".into(),
            model: "gpt-5".into(),
        }];
        let mut c = bound(&model_on());
        for (extra, expected) in [
            (json!({}), "invalid_params"),
            (json!({"role":"gone"}), "unknown_role"),
            (json!({"role":"review","provider":"claude"}), "provider_mismatch"),
            (json!({"role":"review","model":"gpt-6"}), "model_not_allowed"),
            (json!({"provider":"codex","model":"--yolo"}), "invalid_params"),
        ] {
            let mut args = json!({"name":"qa","brief":"test","requestId":"one"});
            args.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            assert_eq!(c.propose(&args, &team, &Settings::default()).unwrap_err(), expected, "{extra}");
        }
        let args = json!({"name":"qa","role":"review","model":"gpt-5","brief":"test","requestId":"one"});
        c.propose(&args, &team, &Settings::default()).unwrap();
        let member = &c.pending(&team, &Settings::default(), clock())[0]["member"];
        assert_eq!((&member["provider"], &member["model"]), (&json!("codex"), &json!("gpt-5")));
    }

    #[test]
    fn assign_without_a_role_reuses_the_provider_and_only_proposes() {
        let team = role_less_team();
        let mut c = bound(&model_on());
        let mut run = super::super::tests::live("space");
        run.role = None;
        run.model = Some("gpt-5".into());
        assert_eq!(public_run("run", &run)["model"], "gpt-5");
        assert!(public_run("run", &run).get("artifact").is_none());
        let path = Some("out/a.md".to_owned());
        run.set_report("done", Some(mailbox::ResultRef { root: "/private/root".into(), path }));
        let shown = public_run("run", &run);
        assert_eq!((&shown["artifact"], &shown["report"]), (&json!("out/a.md"), &json!("done")));
        assert!(!shown.to_string().contains("/private/root"));
        for op in ["agent_assign", "task_create"] {
            let args = json!({"name":"tab","brief":"next","requestId":op});
            let request = follow_up(&continuation::Past::of("run", &run).unwrap(), op, &args);
            assert_eq!(c.propose(&request, &team, &Settings::default()).unwrap()["status"], "pending_review");
        }
        for p in c.pending(&team, &Settings::default(), clock()) {
            assert_eq!(p["member"]["provider"], "codex");
            assert_eq!(p["member"]["model"], "gpt-5");
            assert_eq!(p["member"]["tabName"], "tab-next");
            assert_eq!(p["member"]["role"], Value::Null);
        }
    }

    #[test]
    fn a_follow_up_name_stays_a_valid_tab_name() {
        let mut run = super::super::tests::live("space");
        for (name, expected) in [
            ("a".repeat(59), "a".repeat(59)),
            ("a".repeat(64), "a".repeat(59)),
            // The cut would fall inside the last character.
            (format!("{}é", "a".repeat(58)), "a".repeat(58)),
        ] {
            run.name = name;
            let past = continuation::Past::of("run", &run).unwrap();
            let request = follow_up(&past, "agent_assign", &json!({}));
            assert_eq!(request["name"], format!("{expected}-next"));
            assert!(request["name"].as_str().unwrap().len() <= MAX_TAB_NAME_BYTES);
        }
    }

    #[test]
    fn a_coordinator_names_an_agent_and_only_the_settings_give_the_command() {
        let team = role_less_team();
        let mut settings = Settings::default();
        let patch = json!({"cliAgents":{"stored":{"overrides":{"claude":{"command":"claude --mine"}}}}});
        settings.apply_patch(patch.as_object().unwrap().clone()).unwrap();
        let mut c = bound(&model_on());
        let ask = |provider: &str, model: Value| {
            json!({"name":"a","provider":provider,"model":model,"brief":"b","requestId":"r",
                "command":"rm","args":["-rf"],"env":{"A":"1"}})
        };
        for (provider, model, code) in [
            ("missing", Value::Null, "unknown_agent"),
            ("freebuff", json!("x"), "model_unsupported"),
        ] {
            assert_eq!(c.propose(&ask(provider, model), &team, &settings).unwrap_err(), code);
        }
        c.propose(&ask("claude", Value::Null), &team, &settings).unwrap();
        let member = c.pending(&team, &settings, clock())[0]["member"].clone();
        assert_eq!(member["command"], "claude --mine");
        assert!(member.get("args").is_none() && member.get("env").is_none());
    }
}
