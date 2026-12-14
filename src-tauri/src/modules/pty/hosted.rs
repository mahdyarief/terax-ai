//! Hosted (local host daemon) transport: attach from `after_seq`, replay,
//! detach without closing. Solid has no host-daemon client yet (Wave 2
//! adapter), so this stages the trait surface plus the pure decisions
//! reconcile needs: profile-scoped socket + `control.json` instance
//! verification against the pinned connection, and the attachable set.
//! No global discovery, no writes to production host paths.

use serde::{Deserialize, Serialize};
use specta::Type;

use super::hosted_ids;
use super::view::{LiveEvent, Replay, Upstream};

/// One host-listed PTY. `HostList` PtyInfo carries id/started/exit only:
/// no pane, no instance. Matching therefore needs the trusted creation
/// mapping plus the instance check below — never cwd/title/label guessing.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PtyInfo {
    pub id: u64,
    pub started_ms: u64,
    pub exit: Option<i32>,
}

/// Verified endpoint identity for one profile-scoped host connection.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VerifiedEndpoint {
    pub profile: String,
    pub socket_path: String,
    /// Instance id read from the profile's `control.json`.
    pub instance: String,
    /// Pinned connection generation; changes on every reconnect.
    pub generation: u64,
}

/// The instance a host claims for itself, from its `control.json`.
pub fn instance_matches(endpoint: &VerifiedEndpoint, claimed: &str) -> bool {
    !endpoint.instance.is_empty() && endpoint.instance == claimed
}

/// Decide which missing app ids may join a host listing. An entry is
/// attachable only when the host still lists it open AND the verified
/// endpoint instance matches the pinned connection.
pub fn attachable(
    endpoint: &VerifiedEndpoint,
    claimed_instance: &str,
    missing_app_ids: &[u32],
    listing: &[PtyInfo],
) -> Vec<u32> {
    if !instance_matches(endpoint, claimed_instance) {
        return Vec::new();
    }
    let open: Vec<u64> = listing
        .iter()
        .filter(|info| info.exit.is_none())
        .map(|info| info.id)
        .collect();
    hosted_ids::attachable(missing_app_ids, &open)
}

/// Wave-2 hosted transport placeholder: every operation is recorded but
/// nothing is dialed. Replaced by the real socket client in Wave 2.
#[derive(Default)]
pub struct HostedTransport {
    pub endpoint: Option<VerifiedEndpoint>,
    pub listing: Vec<PtyInfo>,
    pub replay: Option<Replay>,
    pub live: Vec<LiveEvent>,
    pub counters: std::sync::Mutex<super::view::TransportCounters>,
}

impl Upstream for HostedTransport {
    fn list(&self, _host: &str) -> Vec<u64> {
        self.listing.iter().map(|i| i.id).collect()
    }
    fn attach(&self, _id: u32, _after_seq: u64) -> Replay {
        self.replay.clone().unwrap_or(Replay {
            events: vec![],
            truncated: false,
            exit_code: None,
        })
    }
    fn write(&self, _id: u32, _bytes: &[u8]) {
        self.counters.lock().unwrap().write += 1;
    }
    fn detach_upstream(&self, _id: u32) {
        self.counters.lock().unwrap().detach += 1;
    }
    fn stop(&self, _id: u32) {
        self.counters.lock().unwrap().stop += 1;
    }
    fn live_events(&self, _id: u32) -> Vec<LiveEvent> {
        self.live.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn endpoint() -> VerifiedEndpoint {
        VerifiedEndpoint {
            profile: "synthetic".into(),
            socket_path: "/synthetic/terax.sock".into(),
            instance: "inst-1".into(),
            generation: 4,
        }
    }

    #[test]
    fn instance_mismatch_blocks_every_attach() {
        let ep = endpoint();
        let listing = vec![PtyInfo {
            id: 3,
            started_ms: 1,
            exit: None,
        }];
        let missing = vec![hosted_ids::app_id(3).unwrap()];
        assert_eq!(attachable(&ep, "inst-1", &missing, &listing).len(), 1);
        assert!(attachable(&ep, "inst-2", &missing, &listing).is_empty());
        assert!(attachable(&ep, "", &missing, &listing).is_empty());
    }

    #[test]
    fn exited_and_unlisted_shells_are_not_attachable() {
        let ep = endpoint();
        let listing = vec![
            PtyInfo {
                id: 3,
                started_ms: 1,
                exit: None,
            },
            PtyInfo {
                id: 4,
                started_ms: 1,
                exit: Some(0),
            },
        ];
        let missing = vec![
            hosted_ids::app_id(3).unwrap(),
            hosted_ids::app_id(4).unwrap(),
            hosted_ids::app_id(9).unwrap(),
        ];
        assert_eq!(
            attachable(&ep, "inst-1", &missing, &listing),
            vec![hosted_ids::app_id(3).unwrap()]
        );
    }
}

/// Minimal listing entry reconcile consumes (hosted ids already mapped
/// through `hosted_ids::app_id` by the transport).
pub type PtyInfoLike = PtyInfoRow;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PtyInfoRow {
    pub app_pty_id: u32,
    pub exited: bool,
}
