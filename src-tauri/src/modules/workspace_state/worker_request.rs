//! Private 0P messages. Identity, permissions, executable and root are host-owned.
use super::worker_roles::Team;
use crate::modules::agent_adapters::{executable, launch, Launch};
use crate::modules::agent_command;
use crate::modules::agent_resume::continue_args;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use terax_state::settings::Settings;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    pub space_id: String,
    pub activation_epoch: u64,
    pub boot_id: String,
    pub action: Action,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Action {
    Reserve {
        request_id: String,
        members: Vec<Member>,
    },
    Approve {
        request_id: String,
        approval_id: String,
        members: Vec<Member>,
    },
    Cancel {
        request_id: String,
        approval_id: String,
    },
    Takeover {
        run_id: String,
        revision: u64,
    },
    /// Ends a takeover: the coordinator that owned the run directs it again.
    ReturnRun {
        run_id: String,
        revision: u64,
    },
    StopRun {
        run_id: String,
        revision: u64,
    },
    /// The person has pasted the brief, or does not want to.
    DismissBrief {
        run_id: String,
        revision: u64,
    },
    SendMessage {
        run_id: String,
        revision: u64,
        request_id: String,
        message: String,
        #[serde(default)]
        artifact: Option<String>,
    },
    ResolveArtifact {
        run_id: String,
        revision: u64,
        artifact: String,
    },
    List,
    /// How many decisions wait for this caller, for a closed panel.
    Waiting,
    DecideStop {
        id: String,
        allow: bool,
    },
    BindCoordinator {
        pane: Option<u32>,
        #[serde(default)]
        enable: bool,
    },
    StartCoordinator {
        request_id: String,
        provider: String,
        command: String,
        #[serde(default)]
        resume: bool,
    },
    StopCoordinator {
        tab_id: u32,
    },
    ClaimProposals {
        ids: Vec<String>,
    },
    DeclineProposals {
        ids: Vec<String>,
    },
    ClearTasks,
    AllowSession {
        ids: Vec<String>,
        commands: Vec<String>,
        at_once: u32,
        total: u32,
    },
    EndAllow,
    SetApproval {
        mode: String,
    },
    Settings,
    DiscoverSkills,
    SaveSettings {
        team: super::worker_roles::Team,
    },
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Member {
    pub provider: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    pub tab_name: String,
    pub brief: String,
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default)]
    pub skills: Vec<String>,
    #[serde(default)]
    pub task_skills: Vec<String>,
    /// The run this task follows up. The host alone decides whether that
    /// conversation continues.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<String>,
}

pub(super) const MAX_TITLE_CHARS: usize = 80;

/// The visible title of a task: the given one, or the first non-empty line of
/// the brief cut to 80 characters.
pub(super) fn resolve_title(title: Option<&str>, brief: &str) -> Result<String, String> {
    let value = match title {
        Some(title) => title.to_owned(),
        None => brief
            .lines()
            .find(|line| !line.trim().is_empty())
            .unwrap_or("Task")
            .trim()
            .chars()
            .take(MAX_TITLE_CHARS)
            .collect(),
    };
    if value.trim().is_empty() || value.chars().count() > MAX_TITLE_CHARS {
        return Err("invalid_params".into());
    }
    if value.chars().any(char::is_control) {
        return Err("invalid_params".into());
    }
    Ok(value)
}

pub(super) const REPORT_LINE: &str = "When you finish, or need an answer, run: terax task report --message \"<short result>\" [--artifact <file>] [--state question|failed]. Read messages with: terax task inbox.";

pub(super) fn fingerprint(value: impl Serialize) -> Result<String, String> {
    let bytes = serde_json::to_vec(&value).map_err(|_| "invalid_request")?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

fn check_batch(members: &[Member]) -> Result<(), String> {
    if !(1..=crate::modules::agent_tasks::MAX_BATCH_MEMBERS).contains(&members.len()) {
        return Err("expected one to three workers".into());
    }
    let mut names = std::collections::HashSet::new();
    for m in members {
        if m.tab_name.is_empty()
            || m.tab_name.len() > 64
            || m.tab_name.trim() != m.tab_name
            || m.tab_name.chars().any(char::is_control)
            || !names.insert(m.tab_name.to_lowercase())
        {
            return Err("invalid or duplicate tab name".into());
        }
    }
    Ok(())
}

/// The scope of a worker in the agent settings: only local Spaces have workers.
pub(super) const WORKER_SCOPE: &str = "local";

/// What the owner reviews, rebuilt from the saved settings at every step. The
/// digest covers all of it, so approval starts exactly what was shown.
pub(super) struct Review {
    pub members: Vec<Member>,
    pub launches: Vec<Launch>,
    /// Which launches continue an old conversation; their `argv` holds the id,
    /// so the digest covers this too.
    pub continues: Vec<bool>,
    pub digest: String,
}

/// A shell looks the program up on the PATH set in front of it; the last one
/// counts. Windows variable names ignore case. Returns the display command.
pub(super) fn with_program(agent: &mut agent_command::ResolvedAgent) -> Result<String, String> {
    let path = agent.env.iter().rev().find(|(name, _)| {
        name == "PATH" || cfg!(windows) && name.eq_ignore_ascii_case("PATH")
    });
    let program = executable(&agent.program, path.map(|(_, value)| value.as_str()))
        .map_err(|e| e.to_string())?;
    if path.is_some() && program != agent.program {
        agent.command = format!("{} (starts {program})", agent.command);
    }
    agent.program = program;
    Ok(agent.command.clone())
}

/// The command the list and the reserve reply show for one provider.
pub(super) fn display_command(settings: &Settings, provider: &str) -> Option<String> {
    let mut agent = agent_command::resolve(settings, provider, WORKER_SCOPE).ok()?;
    with_program(&mut agent).ok()
}

/// Whether a follow-up with this resume id continues its conversation.
pub(super) fn continues(settings: &Settings, provider: &str, resume: Option<&str>) -> bool {
    let Some(id) = resume else {
        return false;
    };
    agent_command::resolve(settings, provider, WORKER_SCOPE)
        .ok()
        .and_then(|agent| continue_args(provider, &agent, id))
        .is_some()
}

pub(super) struct ReviewScope<'a> {
    pub root: &'a str,
    pub session: &'a str,
    pub epoch: u64,
    pub coordinator: Option<u32>,
}

pub(super) fn review(
    scope: &ReviewScope<'_>,
    team: &Team,
    settings: &Settings,
    members: &[Member],
    resumes: &[Option<String>],
) -> Result<Review, String> {
    let mut members = super::team_store::compose(team, members)?;
    if team.mcp && scope.coordinator.is_some() {
        for member in &mut members {
            if !member.brief.contains(REPORT_LINE) {
                member.brief.push_str("\n\n");
                member.brief.push_str(REPORT_LINE);
            }
            if member.brief.len() > super::worker_roles::MAX_PROMPT_BYTES {
                return Err("prompt_too_large".into());
            }
        }
    }
    check_batch(&members)?;
    let mut continues = Vec::new();
    let launches = members
        .iter()
        .enumerate()
        .map(|(i, member)| {
            let mut agent = agent_command::resolve(settings, &member.provider, WORKER_SCOPE)
                .map_err(|e| format!("{}: {e}", e.code()))?;
            let session = resumes.get(i).and_then(Option::as_deref);
            let args = session.and_then(|id| continue_args(&member.provider, &agent, id));
            continues.push(args.is_some());
            if let Some(args) = args {
                agent.args = args;
            }
            with_program(&mut agent)?;
            launch(agent, member.model.as_deref(), &member.brief).map_err(|e| e.to_string())
        })
        .collect::<Result<Vec<_>, String>>()?;
    let digest = fingerprint((
        scope.coordinator,
        team.revision,
        scope.root,
        &members,
        &launches,
        scope.session,
        scope.epoch,
    ))?;
    Ok(Review {
        members,
        launches,
        continues,
        digest,
    })
}

/// A member as the panel shows it. `command` goes out only: `Member` has no
/// such field, so a request that carries one is refused.
pub(super) fn shown(member: &Member, command: Option<&str>) -> serde_json::Value {
    let mut value = serde_json::json!(member);
    if let Some(command) = command {
        value["command"] = command.into();
    }
    value
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    #[test]
    fn title_defaults_to_the_first_line_and_enforces_limits() {
        assert_eq!(resolve_title(None, "\n  first line  \nsecond").unwrap(), "first line");
        let long = "x".repeat(100);
        let cut = resolve_title(None, &long).unwrap();
        assert_eq!(cut.chars().count(), MAX_TITLE_CHARS);
        assert!(cut.chars().all(|c| c == 'x'));
        assert!(resolve_title(Some(&"t".repeat(81)), "b").is_err());
        assert_eq!(resolve_title(Some(&"t".repeat(80)), "b").unwrap(), "t".repeat(80));
        for bad in ["", "   ", "two\nlines", "tab\there"] {
            assert!(resolve_title(Some(bad), "b").is_err(), "{bad:?}");
        }
    }

    #[test]
    fn the_report_line_is_in_the_review_and_the_argv_once_and_absent_without_a_bound_coordinator() {
        let team = Team { mcp: true, ..Team::default() };
        let task = Member {
            provider: "codex".into(),
            tab_name: "review".into(),
            brief: "do the work".into(),
            ..Member::default()
        };
        let look = |coordinator: Option<u32>, team: &Team| {
            let scope = ReviewScope { root: "/root", session: "s", epoch: 1, coordinator };
            review(&scope, team, &settings("--safe"), std::slice::from_ref(&task), &[]).unwrap()
        };
        let bound = look(Some(7), &team);
        assert_eq!(bound.members[0].brief.matches(REPORT_LINE).count(), 1);
        let argv = bound.launches[0].argv.join("\0");
        assert_eq!(argv.matches(REPORT_LINE).count(), 1);
        let absent = look(None, &team);
        assert!(!absent.members[0].brief.contains(REPORT_LINE));
        assert!(!absent.launches[0].argv.join("\0").contains(REPORT_LINE));
        let mcp_off = look(Some(7), &Team { mcp: false, ..Team::default() });
        assert!(!mcp_off.members[0].brief.contains(REPORT_LINE));
        assert_ne!(bound.digest, absent.digest);
        // The size limit counts the line.
        let huge = Member { brief: "x".repeat(16 * 1024 - 10), ..task.clone() };
        let scope = ReviewScope { root: "/root", session: "s", epoch: 1, coordinator: Some(7) };
        let error = review(&scope, &team, &settings("--safe"), &[huge], &[]).err().unwrap();
        assert_eq!(error, "prompt_too_large");
    }

    #[test]
    fn the_title_is_part_of_the_reviewed_content() {
        let team = Team { mcp: true, ..Team::default() };
        let scope = ReviewScope { root: "/root", session: "s", epoch: 1, coordinator: None };
        let member = Member {
            provider: "codex".into(),
            tab_name: "a".into(),
            brief: "first\nsecond".into(),
            ..Member::default()
        };
        let digest = |m: &Member| {
            review(&scope, &team, &settings("--safe"), std::slice::from_ref(m), &[])
                .unwrap()
                .digest
        };
        let base = digest(&member);
        let titled = Member { title: Some("another".into()), ..member.clone() };
        assert_ne!(base, digest(&titled));
        let explicit = Member { title: Some("first".into()), ..member.clone() };
        assert_eq!(base, digest(&explicit), "an explicit default is the same reviewed content");
        let invalid = Member { title: Some("t".repeat(81)), ..member.clone() };
        let scope2 = scope;
        let fails = review(&scope2, &team, &settings("--safe"), &[invalid], &[]).err();
        assert_eq!(fails.as_deref(), Some("invalid_params"));
    }

    #[test]
    fn independent_workers_can_share_a_provider_but_not_an_alias() {
        let member = |name: &str| Member {
            provider: "codex".into(),
            brief: "run checks".into(),
            tab_name: name.into(),
            ..Member::default()
        };
        assert!(check_batch(&[]).is_err());
        assert!(check_batch(&[member("one")]).is_ok());
        assert!(check_batch(&[member("one"), member("two"), member("three")]).is_ok());
        assert!(check_batch(&[
            member("one"),
            member("two"),
            member("three"),
            member("four")
        ])
        .is_err());
        assert!(check_batch(&[member("one"), member("ONE")]).is_err());
    }

    /// Settings whose codex command is this test binary, so it always exists.
    pub(in super::super) fn settings(args: &str) -> Settings {
        let own = std::env::current_exe().unwrap();
        let mut settings = Settings::default();
        let patch = serde_json::json!({"cliAgents": {"stored": {"overrides": {
            "codex": {"command": format!("'{}' {args}", own.display())}
        }}}});
        settings.apply_patch(patch.as_object().unwrap().clone()).unwrap();
        settings
    }

    #[test]
    fn approval_binds_scope_content_and_resolved_command() {
        let scope = |root, session, epoch, coordinator| ReviewScope { root, session, epoch, coordinator };
        let base = scope("/root", "doc", 1, Some(7));
        let team = Team::default();
        let task = Member {
            provider: "codex".into(),
            tab_name: "review".into(),
            brief: "one\ntwo".into(),
            ..Member::default()
        };
        let digest = |s: &ReviewScope, team: &Team, args: &str, task: &Member| {
            review(s, team, &settings(args), std::slice::from_ref(task), &[]).unwrap().digest
        };
        let shown = digest(&base, &team, "--safe", &task);
        assert_eq!(shown, digest(&base, &team, "--safe", &task));
        for other in [
            scope("/other", "doc", 1, Some(7)),
            scope("/root", "other", 1, Some(7)),
            scope("/root", "doc", 3, Some(7)),
            scope("/root", "doc", 1, None),
        ] {
            assert_ne!(shown, digest(&other, &team, "--safe", &task));
        }
        assert_ne!(shown, digest(&base, &team, "--yolo", &task));
        let edited = Team { revision: 1, ..Team::default() };
        assert_ne!(shown, digest(&base, &edited, "--safe", &task));
        for changed in [
            Member { brief: "one".into(), ..task.clone() },
            Member { model: Some("gpt-5".into()), ..task.clone() },
        ] {
            assert_ne!(shown, digest(&base, &team, "--safe", &changed));
        }
    }

    #[test]
    fn review_refuses_unknown_agents_shell_commands_and_option_models() {
        let scope = ReviewScope { root: "/root", session: "doc", epoch: 1, coordinator: None };
        let error = |args: &str, provider: &str, model: Option<&str>| {
            let task = Member {
                provider: provider.into(),
                model: model.map(Into::into),
                tab_name: "a".into(),
                brief: "b".into(),
                ..Member::default()
            };
            review(&scope, &Team::default(), &settings(args), &[task], &[]).err().unwrap()
        };
        assert!(error("", "missing", None).starts_with("unknown_agent: "));
        assert!(error("| tee log", "codex", None).starts_with("unsupported_command: "));
        assert_eq!(error("", "codex", Some("--yolo")), "invalid_params");
        assert_eq!(error("", "/bin/sh", None), "invalid_provider");
    }

    #[cfg(unix)]
    #[test]
    fn the_last_path_in_the_command_decides_the_program() {
        use std::os::unix::fs::PermissionsExt;
        let (old, new) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        for dir in [&old, &new] {
            let program = dir.path().join("terax-two-folders");
            std::fs::write(&program, "#!/bin/sh\n").unwrap();
            std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let scope = ReviewScope { root: "/root", session: "doc", epoch: 1, coordinator: None };
        let task = Member {
            provider: "codex".into(),
            tab_name: "a".into(),
            brief: "b".into(),
            ..Member::default()
        };
        let launch = |command: &str| {
            let mut settings = Settings::default();
            let patch = serde_json::json!({"cliAgents": {"stored": {"overrides": {
                "codex": {"command": command}
            }}}});
            settings.apply_patch(patch.as_object().unwrap().clone()).unwrap();
            review(&scope, &Team::default(), &settings, std::slice::from_ref(&task), &[])
                .map(|mut r| r.launches.remove(0))
        };
        let (old, new) = (old.path().display(), new.path().display());
        let command = format!("PATH={old} PATH={new} terax-two-folders");
        let made = launch(&command).unwrap();
        let program = format!("{new}/terax-two-folders");
        assert_eq!(made.argv[0], program);
        assert_eq!(made.command, format!("{command} (starts {program})"));
        // An absolute program already says what starts.
        let command = format!("PATH={old} {program}");
        assert_eq!(launch(&command).unwrap().command, command);
        assert_eq!(launch("terax-two-folders").err().unwrap(), "CLI unavailable");
    }

    #[test]
    fn rejects_caller_selected_identity_or_program() {
        let mut value = serde_json::json!({"spaceId":"a","activationEpoch":1,"bootId":"boot","action":{"kind":"list"}});
        assert!(serde_json::from_value::<Request>(value.clone()).is_ok());
        value["sessionId"] = "other".into();
        assert!(serde_json::from_value::<Request>(value).is_err());
        for field in ["executable", "command", "args", "env", "flag", "modelFlag", "sessionId", "conversation"] {
            let mut member = serde_json::json!({"provider":"codex","tabName":"review","brief":"x"});
            assert!(serde_json::from_value::<Member>(member.clone()).is_ok());
            member[field] = "/other".into();
            assert!(serde_json::from_value::<Member>(member).is_err(), "{field}");
            let mut spawn = serde_json::json!({"name":"a","provider":"codex","brief":"x","requestId":"r"});
            assert!(terax_control_protocol::public::validate("agent_spawn", spawn.clone()).is_ok());
            spawn[field] = "/other".into();
            assert!(terax_control_protocol::public::validate("agent_spawn", spawn).is_err(), "{field}");
        }
        let spawn = serde_json::json!({"name":"a","provider":"codex","brief":"x","requestId":"r","origin":"run-1"});
        assert!(terax_control_protocol::public::validate("agent_spawn", spawn).is_err());
        // What the panel is shown cannot come back as input.
        let echoed = shown(&Member::default(), Some("codex --x"));
        assert_eq!(echoed["command"], "codex --x");
        assert!(serde_json::from_value::<Member>(echoed).is_err());
    }
    #[test]
    fn approval_and_allowance_actions_are_strict_and_unknown_to_agents() {
        let parse = |action: serde_json::Value| {
            serde_json::from_value::<Request>(serde_json::json!({
                "spaceId":"s","activationEpoch":1,"bootId":"b","action":action
            }))
        };
        assert!(parse(serde_json::json!({"kind":"allowSession","ids":["p1"],"commands":["codex"],"atOnce":3,"total":10})).is_ok());
        assert!(parse(serde_json::json!({"kind":"endAllow"})).is_ok());
        assert!(parse(serde_json::json!({"kind":"setApproval","mode":"always"})).is_ok());
        for bad in [
            serde_json::json!({"kind":"allowSession","ids":["p1"],"atOnce":3,"total":10}),
            serde_json::json!({"kind":"allowSession","ids":["p1"],"commands":["x"],"atOnce":3}),
            serde_json::json!({"kind":"setApproval","mode":"always","widen":true}),
        ] {
            assert!(parse(bad.clone()).is_err(), "{bad}");
        }
        for op in ["setApproval", "allowSession", "endAllow"] {
            assert!(terax_control_protocol::public::validate(op, serde_json::json!({}))
                .unwrap_err()
                .starts_with("unsupported"));
        }
    }

    #[test]
    fn stop_run_requires_run_and_revision_only() {
        let value = serde_json::json!({"spaceId":"a","activationEpoch":1,"bootId":"boot",
            "action":{"kind":"stopRun","runId":"run","revision":2}});
        let request: Request = serde_json::from_value(value).unwrap();
        assert!(matches!(request.action, Action::StopRun { run_id, revision } if run_id == "run" && revision == 2));
        let missing = serde_json::json!({"spaceId":"a","activationEpoch":1,"bootId":"boot",
            "action":{"kind":"stopRun","runId":"run"}});
        assert!(serde_json::from_value::<Request>(missing).is_err());
        let extra = serde_json::json!({"spaceId":"a","activationEpoch":1,"bootId":"boot",
            "action":{"kind":"stopRun","runId":"run","revision":2,"permissions":true}});
        assert!(serde_json::from_value::<Request>(extra).is_err());
    }
}
