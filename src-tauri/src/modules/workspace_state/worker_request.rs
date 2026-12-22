//! Private 0P messages. Identity, permissions, executable and root are host-owned.
use crate::modules::agent_adapters::{interactive_argv, AgentProvider, TrustedProfile};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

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
    StopRun {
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
    DecideStop {
        id: String,
        allow: bool,
    },
    BindCoordinator {
        pane: Option<u32>,
    },
    ClaimProposals {
        ids: Vec<String>,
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
    pub model: Option<String>,
    pub tab_name: String,
    pub brief: String,
    #[serde(default)]
    pub role: Option<String>,
    #[serde(default)]
    pub skills: Vec<String>,
    #[serde(default)]
    pub task_skills: Vec<String>,
}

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
        AgentProvider::parse(&m.provider).map_err(|_| "unsupported worker profile")?;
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

pub(super) fn resolve(members: &[Member]) -> Result<Vec<TrustedProfile>, String> {
    check_batch(members)?;
    members
        .iter()
        .map(|member| {
            let path = which::which(&member.provider).map_err(|_| "CLI unavailable")?;
            let profile =
                TrustedProfile::new(&member.provider, path.to_str().ok_or("invalid CLI path")?)
                    .map_err(|e| e.to_string())?;
            interactive_argv(&profile, member.model.as_deref(), &member.brief).map_err(|e| e.to_string())?;
            Ok(profile)
        })
        .collect()
}

pub(super) fn batch_digest(
    root: &str,
    members: &[Member],
    profiles: &[TrustedProfile],
    session: &str,
    epoch: u64,
) -> Result<String, String> {
    let programs = profiles
        .iter()
        .map(|p| (p.provider().as_str(), p.executable()))
        .collect::<Vec<_>>();
    fingerprint((root, members, programs, session, epoch))
}

#[cfg(test)]
mod tests {
    use super::*;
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
        assert!(check_batch(&[Member {
            provider: "/bin/sh".into(),
            ..member("one")
        }])
        .is_err());
    }

    #[test]
    fn approval_binds_scope_content_and_program() {
        let profiles = [TrustedProfile::new("codex", "codex").unwrap()];
        let mut task = [Member {
            provider: "codex".into(),
            tab_name: "review".into(),
            brief: "one\ntwo".into(),
            ..Member::default()
        }];
        let digest = batch_digest("/root", &task, &profiles, "doc", 1).unwrap();
        for (root, session, epoch) in [
            ("/other", "doc", 1),
            ("/root", "other", 1),
            ("/root", "doc", 3),
        ] {
            assert_ne!(
                digest,
                batch_digest(root, &task, &profiles, session, epoch).unwrap()
            );
        }
        assert_ne!(digest, batch_digest("/root", &task, &[], "doc", 1).unwrap());
        task[0].model = Some("gpt-5".into());
        assert_ne!(digest, batch_digest("/root", &task, &profiles, "doc", 1).unwrap());
        task[0].model = None;
        task[0].brief.push('!');
        assert_ne!(
            digest,
            batch_digest("/root", &task, &profiles, "doc", 1).unwrap()
        );
    }
    #[test]
    fn rejects_caller_selected_identity_or_program() {
        let mut value = serde_json::json!({"spaceId":"a","activationEpoch":1,"bootId":"boot","action":{"kind":"list"}});
        assert!(serde_json::from_value::<Request>(value.clone()).is_ok());
        value["sessionId"] = "other".into();
        assert!(serde_json::from_value::<Request>(value).is_err());
        let member = serde_json::json!({"provider":"codex","tabName":"review","brief":"x","executable":"/other"});
        assert!(serde_json::from_value::<Member>(member).is_err());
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
