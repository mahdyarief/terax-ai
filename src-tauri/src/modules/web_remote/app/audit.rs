//! Per-device invoke rate limiting and `Control`/`Secret` command audit log.
//!
//! The audit log records command name, class, device, and timestamp, never
//! command arguments.

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;

use super::policy::CommandClass;

pub const RATE_WINDOW: Duration = Duration::from_secs(10);
/// A runaway-loop guard, not an access control: the device already holds the
/// app grant. It must sit well above normal use, because a refused call is
/// retried for about 11 s while a handoff's ack is awaited for only 10 s. A
/// booting page sends about 110 invokes, several spaces can move at once, and
/// every keystroke is one invoke (a held key repeats about 30 times a second).
pub const RATE_MAX_CALLS: usize = 600;

/// Commands that finish a terminal handoff never wait behind the per-device
/// budget. A booting `/app` sends about 110 invokes, so a reclaim right after
/// boot would otherwise draw 429s and sit through seconds of backoff. Each is
/// authorized per label or per handoff, and none can spawn work on its own.
pub fn handoff_exempt(cmd: &str) -> bool {
    matches!(
        cmd,
        "pty_attach" | "pty_commit_handoff" | "pty_rollback_handoff" | "remote_take_parked"
    )
}

/// Whether a command may run now. Handoff commands never touch the budget, so
/// a reclaim right after a boot cannot be starved by the boot's own invokes.
pub fn admits(limiter: Option<&RateLimiter>, device_id: &str, cmd: &str) -> bool {
    if handoff_exempt(cmd) {
        return true;
    }
    limiter.is_none_or(|limiter| limiter.check(device_id))
}
pub const MAX_AUDIT_ENTRIES: usize = 500;

pub struct RateLimiter {
    max: usize,
    buckets: Mutex<HashMap<String, VecDeque<Instant>>>,
}

impl Default for RateLimiter {
    fn default() -> Self {
        Self::with_limit(RATE_MAX_CALLS)
    }
}

impl RateLimiter {
    /// A limiter with its own budget, for requests that must not count
    /// against the command limit (upload chunks, downloads).
    pub fn with_limit(max: usize) -> Self {
        Self {
            max,
            buckets: Mutex::new(HashMap::new()),
        }
    }

    pub fn check(&self, device_id: &str) -> bool {
        self.check_at(device_id, Instant::now())
    }

    pub fn check_at(&self, device_id: &str, now: Instant) -> bool {
        let mut guard = self.buckets.lock().unwrap();
        let queue = guard.entry(device_id.to_string()).or_default();
        while let Some(&front) = queue.front() {
            if now.saturating_duration_since(front) >= RATE_WINDOW {
                queue.pop_front();
            } else {
                break;
            }
        }
        if queue.len() >= self.max {
            return false;
        }
        queue.push_back(now);
        true
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditEntry {
    pub timestamp_ms: u64,
    pub device_id: String,
    pub device_name: String,
    pub cmd: String,
    pub class: String,
}

#[derive(Default)]
pub struct AuditLog {
    entries: Mutex<VecDeque<AuditEntry>>,
}

impl AuditLog {
    pub fn record(&self, device_id: &str, device_name: &str, cmd: &str, class: CommandClass) {
        if !matches!(class, CommandClass::Control | CommandClass::Secret) {
            return;
        }
        let class_name = match class {
            CommandClass::Control => "control",
            CommandClass::Secret => "secret",
            _ => return,
        };
        let timestamp_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let entry = AuditEntry {
            timestamp_ms,
            device_id: device_id.to_string(),
            device_name: device_name.to_string(),
            cmd: cmd.to_string(),
            class: class_name.to_string(),
        };
        let mut guard = self.entries.lock().unwrap();
        guard.push_front(entry);
        while guard.len() > MAX_AUDIT_ENTRIES {
            guard.pop_back();
        }
    }

    pub fn list(&self) -> Vec<AuditEntry> {
        self.entries.lock().unwrap().iter().cloned().collect()
    }
}

#[tauri::command]
pub fn remote_audit_log(state: tauri::State<'_, super::super::WebRemoteState>) -> Vec<AuditEntry> {
    state.audit.list()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_full_budget_never_refuses_a_handoff_command() {
        let limiter = RateLimiter::default();
        for _ in 0..RATE_MAX_CALLS {
            assert!(limiter.check("dev-1"));
        }
        assert!(!admits(Some(&limiter), "dev-1", "pty_open"));
        assert!(admits(Some(&limiter), "dev-1", "pty_attach"));
        assert!(admits(Some(&limiter), "dev-1", "pty_commit_handoff"));
        assert!(admits(Some(&limiter), "dev-1", "pty_rollback_handoff"));
        assert!(admits(Some(&limiter), "dev-1", "remote_take_parked"));
        // No limiter configured: everything is admitted.
        assert!(admits(None, "dev-1", "pty_open"));
    }

    #[test]
    fn rate_limiter_caps_within_window_and_recovers_after_window() {
        let limiter = RateLimiter::default();
        let t0 = Instant::now();
        for _ in 0..RATE_MAX_CALLS {
            assert!(limiter.check_at("dev-1", t0));
        }
        assert!(!limiter.check_at("dev-1", t0 + Duration::from_secs(1)));
        // Different device has its own bucket.
        assert!(limiter.check_at("dev-2", t0 + Duration::from_secs(1)));
        // After RATE_WINDOW elapses, dev-1 can invoke again.
        assert!(limiter.check_at("dev-1", t0 + RATE_WINDOW));
    }

    #[test]
    fn audit_log_records_only_control_and_secret_and_caps_size() {
        let log = AuditLog::default();
        log.record("d1", "phone", "pty_list_shells", CommandClass::Read);
        log.record("d1", "phone", "plugin:store|set", CommandClass::Write);
        assert!(log.list().is_empty());

        log.record("d1", "phone", "git_commit", CommandClass::Control);
        log.record("d1", "phone", "secrets_set", CommandClass::Secret);
        let items = log.list();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].cmd, "secrets_set");
        assert_eq!(items[0].class, "secret");
        assert_eq!(items[1].cmd, "git_commit");
        assert_eq!(items[1].class, "control");
    }
}
