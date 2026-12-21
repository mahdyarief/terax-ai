//! Private 0P messages. Identity, permissions, executable and root are host-owned.
use crate::modules::agent_adapters::{interactive_argv, TrustedProfile};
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
    List,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Member {
    pub provider: String,
    pub tab_name: String,
    pub brief: String,
}

pub(super) fn fingerprint(value: impl Serialize) -> Result<String, String> {
    let bytes = serde_json::to_vec(&value).map_err(|_| "invalid_request")?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

pub(super) fn resolve(members: &[Member]) -> Result<Vec<TrustedProfile>, String> {
    if members.len() != 2 || members[0].provider != "claude" || members[1].provider != "codex" {
        return Err("unsupported worker profile".into());
    }
    members
        .iter()
        .map(|member| {
            let path = which::which(&member.provider).map_err(|_| "CLI unavailable")?;
            let profile =
                TrustedProfile::new(&member.provider, path.to_str().ok_or("invalid CLI path")?)
                    .map_err(|e| e.to_string())?;
            interactive_argv(&profile, &member.brief).map_err(|e| e.to_string())?;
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
    let programs = profiles.iter().map(|p| p.executable()).collect::<Vec<_>>();
    fingerprint((root, members, programs, session, epoch))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn approval_binds_scope_content_and_program() {
        let profiles = [TrustedProfile::new("codex", "codex").unwrap()];
        let mut task = [Member {
            provider: "codex".into(),
            tab_name: "review".into(),
            brief: "one\ntwo".into(),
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
}
