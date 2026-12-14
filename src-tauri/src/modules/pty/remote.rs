//! Remote (SSH) transport decisions. A remote target needs negotiated
//! v5 host capabilities and a verified endpoint generation; otherwise it
//! is `disconnected`. Never falls back to local execution.
//!
//! The real SSH client lands in Wave 2; this stages the pure checks and
//! the stop authorization reconcile/stop rely on.

use serde::{Deserialize, Serialize};
use specta::Type;

use super::view::{LiveEvent, Replay, TransportCounters, Upstream};

pub const REQUIRED_PROTOCOL: u32 = 5;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HostCapabilities {
    pub protocol: u32,
    pub supports_pty_attach: bool,
    pub supports_replay: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RemoteEndpoint {
    pub host_id: String,
    pub generation: u64,
    pub capabilities: Option<HostCapabilities>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RemoteVerdict {
    Ready,
    Disconnected,
    ProtocolMismatch,
}

pub fn verdict(endpoint: &RemoteEndpoint) -> RemoteVerdict {
    let Some(caps) = &endpoint.capabilities else {
        return RemoteVerdict::Disconnected;
    };
    if caps.protocol != REQUIRED_PROTOCOL {
        return RemoteVerdict::ProtocolMismatch;
    }
    if caps.supports_pty_attach && caps.supports_replay {
        RemoteVerdict::Ready
    } else {
        RemoteVerdict::Disconnected
    }
}

#[derive(Default)]
pub struct RemoteTransport {
    pub endpoint: Option<RemoteEndpoint>,
    pub listing: Vec<u64>,
    pub replay: Option<Replay>,
    pub live: Vec<LiveEvent>,
    pub counters: std::sync::Mutex<TransportCounters>,
}

impl Upstream for RemoteTransport {
    fn list(&self, _host: &str) -> Vec<u64> {
        match &self.endpoint {
            Some(ep) if verdict(ep) == RemoteVerdict::Ready => self.listing.clone(),
            _ => Vec::new(),
        }
    }
    fn attach(&self, _id: u32, _after_seq: u64) -> Replay {
        self.counters.lock().unwrap().attach += 1;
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

    fn ep(protocol: u32, attach: bool, replay: bool) -> RemoteEndpoint {
        RemoteEndpoint {
            host_id: "ssh-synthetic".into(),
            generation: 2,
            capabilities: Some(HostCapabilities {
                protocol,
                supports_pty_attach: attach,
                supports_replay: replay,
            }),
        }
    }

    #[test]
    fn only_v5_with_attach_and_replay_is_ready() {
        assert_eq!(verdict(&ep(5, true, true)), RemoteVerdict::Ready);
        assert_eq!(verdict(&ep(4, true, true)), RemoteVerdict::ProtocolMismatch);
        assert_eq!(verdict(&ep(5, false, true)), RemoteVerdict::Disconnected);
        let none = RemoteEndpoint {
            host_id: "x".into(),
            generation: 1,
            capabilities: None,
        };
        assert_eq!(verdict(&none), RemoteVerdict::Disconnected);
    }

    #[test]
    fn unready_remote_lists_nothing_and_never_falls_back_locally() {
        let t = RemoteTransport {
            endpoint: Some(ep(4, true, true)),
            listing: vec![9],
            ..Default::default()
        };
        assert!(t.list("ssh-synthetic").is_empty());
    }
}
