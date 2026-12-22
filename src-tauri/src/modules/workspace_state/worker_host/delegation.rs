use super::super::{team_store, worker_request::Member, worker_roles::Team};
use super::*;

pub(super) struct Proposal {
    digest: String,
    pub(super) until: u64,
    pub(super) member: Option<Member>,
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
    tab: u32,
    epoch: u32,
    revision: u32,
    pub(super) proposals: HashMap<String, Proposal>,
}
impl Coordinator {
    /// The switch and team settings are still the ones this binding was made under.
    fn settings_current(&self, meta: &SpaceMeta, team: &Team) -> bool {
        let pref = meta.orchestration.unwrap_or_default();
        pref.enabled
            && team.mcp
            && team.revision == self.revision
            && pref.activation_epoch == self.epoch
    }
    pub(super) fn valid(
        &self,
        app: &AppHandle,
        model: &Workspace,
        meta: &SpaceMeta,
        team: &Team,
    ) -> bool {
        self.settings_current(meta, team)
            && terminal_leaf(model, self.tab, self.pane)
                .is_some_and(|(t, m)| !t.private && m.id == meta.id && m.env.is_local())
            && app
                .state::<PtyState>()
                .pane_target(self.pane, Some(self.pty))
                .is_some_and(|t| t.owner.as_ref() == meta.terminal_window())
    }
    fn propose(&mut self, request: &Value, team: &Team) -> Result<Value, String> {
        let role = team
            .roles
            .iter()
            .find(|r| r.id == request["role"])
            .ok_or("unknown_role")?;
        let id = fingerprint((&request["requestId"], self.pty, self.epoch))?;
        let digest = fingerprint(request)?;
        let now = clock();
        self.proposals.retain(|_, p| p.until > now);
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
        let member = Member {
            provider: role.provider.clone(),
            role: Some(role.id.clone()),
            tab_name: request["name"]
                .as_str()
                .ok_or("invalid_params")?
                .to_string(),
            brief: request["brief"]
                .as_str()
                .ok_or("invalid_params")?
                .to_string(),
            ..Default::default()
        };
        team_store::compose(team, std::slice::from_ref(&member))?;
        self.proposals.insert(
            id.clone(),
            Proposal {
                digest,
                until: now + 60000,
                member: Some(member),
            },
        );
        Ok(json!({"proposalId":id,"status":"pending_review"}))
    }
}

pub(super) fn bind(
    app: &AppHandle,
    model: &Workspace,
    meta: &SpaceMeta,
    pane: u32,
    revision: u32,
    host: &Workers,
) -> Result<Coordinator, String> {
    let tab = resolve_control_context(model, Some(pane))
        .filter(|c| c.source == "caller" && c.space_id == meta.id)
        .and_then(|c| c.tab_id)
        .ok_or("no_context")?;
    let target = app
        .state::<PtyState>()
        .pane_target(pane, None)
        .ok_or("no_context")?;
    if !meta.env.is_local()
        || model.is_remote_preserved(&meta.id)
        || host.live.values().any(|r| r.pty == target.pty_id)
        || target.owner.as_ref() != meta.terminal_window()
        || terminal_leaf(model, tab, pane).is_none_or(|(t, _)| t.private)
    {
        return Err("ineligible terminal".into());
    }
    Ok(Coordinator {
        pane,
        pty: target.pty_id,
        tab,
        revision,
        epoch: meta.orchestration.unwrap_or_default().activation_epoch,
        proposals: HashMap::new(),
        stops: HashMap::new(),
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
    app.state::<WorkspaceService>()
        .with_session(|s| dispatch_scoped(s, app, pane, pty, op, args))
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
    let Workers {
        live,
        coordinators,
        report_seq,
        ..
    } = &mut *host;
    let current = |r: &Live| {
        r.space == meta.id
            && r.team_revision == team.revision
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
                for m in messages.into_iter().rev() {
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
            "skill_list" => Ok(json!(run.skills)),
            "skill_read" => read_skill(&team, &args["id"], &run.skills),
            "task_report" => {
                run.report = Some(
                    args["message"]
                        .as_str()
                        .ok_or("invalid_params")?
                        .to_string(),
                );
                // A name can move to another tab after a report. The approval
                // revision must not match a different worker's report.
                *report_seq = report_seq.checked_add(1).ok_or("revision_overflow")?;
                run.task_revision = *report_seq;
                Ok(json!({"status":"reported"}))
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
        runs.push(json!({"runId":id,"name":run.name,"provider":run.provider,"revision":run.task_revision,"report":run.report,"complete":run.complete}));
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
                let base = dunce::canonicalize(root).map_err(|_| "not_found")?;
                let relative = std::path::Path::new(path);
                if !relative
                    .components()
                    .all(|x| matches!(x, std::path::Component::Normal(_)))
                {
                    return Err("permission_denied".into());
                }
                let target = dunce::canonicalize(base.join(relative)).map_err(|_| "not_found")?;
                if !target.starts_with(&base) || !target.is_file() {
                    return Err("permission_denied".into());
                }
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
        "agent_spawn" => c.propose(args, &team),
        "agent_status" | "task_complete" | "agent_stop" | "task_create" | "agent_assign" => {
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
            if op == "agent_assign" || op == "task_create" {
                let role = r.role.as_ref().ok_or("unsupported")?;
                let mut request = args.clone();
                request["role"] = json!(role);
                request["name"] = json!(format!("{}-next", r.name));
                request["operation"] = json!(op);
                request["origin"] = item["runId"].clone();
                let mut result = c.propose(&request, &team)?;
                result["delivery"] = json!("new_run_requires_review");
                return Ok(result);
            }
            if item["revision"] != args["revision"] || r.report.is_none() || r.complete {
                return Err("stale_context".into());
            }
            r.complete = true;

            Ok(json!({"status":"complete"}))
        }
        _ => Err("unsupported".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::super::super::worker_roles::{Role, Skill};
    use super::*;
    #[test]
    fn retries_never_recreate_claimed_drafts() {
        let mut c = Coordinator {
            pane: 1,
            pty: 2,
            tab: 3,
            epoch: 4,
            revision: 0,
            proposals: HashMap::new(),
            stops: HashMap::new(),
        };
        let team = Team {
            roles: vec![Role {
                id: "review".into(),
                provider: "codex".into(),
                ..Default::default()
            }],
            ..Default::default()
        };
        let mut args = json!({"name":"qa","role":"review","brief":"test","requestId":"one"});
        let first = c.propose(&args, &team).unwrap();
        assert_eq!(first, c.propose(&args, &team).unwrap());
        let key = first["proposalId"].as_str().unwrap();
        assert_eq!(
            c.proposals
                .get_mut(key)
                .unwrap()
                .member
                .take()
                .unwrap()
                .provider,
            "codex"
        );
        assert_eq!(c.propose(&args, &team).unwrap()["status"], "claimed");
        args["brief"] = json!("different");
        assert_eq!(c.propose(&args, &team).unwrap_err(), "request_conflict");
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

    fn bound(model: &Workspace, team: &Team) -> Coordinator {
        let pref = model.spaces()[0].meta.orchestration.unwrap();
        Coordinator {
            pane: 1,
            pty: 2,
            tab: 3,
            epoch: pref.activation_epoch,
            revision: team.revision,
            proposals: HashMap::new(),
            stops: HashMap::new(),
        }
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
        let old = bound(&model, &team);
        assert!(old.settings_current(&model.spaces()[0].meta, &team));
        toggle(&mut model, false);
        assert!(!old.settings_current(&model.spaces()[0].meta, &team));
        toggle(&mut model, true);
        assert!(!old.settings_current(&model.spaces()[0].meta, &team));
        assert!(bound(&model, &team).settings_current(&model.spaces()[0].meta, &team));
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
            let mut old = bound(&model, &team);
            let args = json!({"name":"qa","role":"review","brief":"test","requestId":"one"});
            old.propose(&args, &team).unwrap();
            assert!(old.settings_current(meta, &team));

            let mut changed = team.clone();
            edit(&mut changed);
            team_store::save(&path, changed).unwrap();
            let reloaded = team_store::load(&path).unwrap();
            assert_eq!(reloaded.revision, team.revision + 1);
            assert!(!old.settings_current(meta, &reloaded));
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
            let mut c = bound(&model, team);
            let id = c.propose(&args, team).unwrap()["proposalId"].clone();
            c.proposals.get_mut(id.as_str().unwrap()).unwrap().member.take().unwrap()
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
}
