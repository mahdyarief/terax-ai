//! Solid access seam owned by the integrator (I) in `remote_access.rs`.
//!
//! This module only defines the shapes `web_remote` consumes. Until I
//! attaches a provider with `WebRemoteState::attach_access`, every check
//! fails closed: no snapshot is served and no PTY is authorized. A monitor
//! document nonce never grants access alone; it only correlates a document
//! with the authenticated device and grant epoch that first used it.

use std::collections::{BTreeSet, HashMap};
use std::sync::Mutex;

use super::tabs::TabSnapshot;

/// Mirrors I's `AccessScope` (authenticated state only, never headers).
#[derive(Clone, Debug)]
pub struct AccessScope {
    pub device_id: String,
    pub tab: String,
    pub session_id: String,
    pub document_id: String,
    pub grant_epoch: u64,
    pub space_ids: BTreeSet<String>,
}

#[derive(Clone, Debug)]
pub struct AccessError {
    pub code: String,
    pub message: String,
}

impl AccessError {
    pub fn denied(message: &str) -> Self {
        Self {
            code: "forbidden".into(),
            message: message.into(),
        }
    }
}

/// Provider I implements in `remote_access.rs` on an app-managed service.
pub trait AccessProvider: Send + Sync {
    fn current(&self, scope: &AccessScope) -> bool;
    fn snapshot(&self, scope: &AccessScope) -> Result<TabSnapshot, AccessError>;
    fn authorize_pty(&self, scope: &AccessScope, pty_id: u32) -> Result<(), AccessError>;
    /// Tab mutation route-through: I performs the action after scope and
    /// stamp comparison. `Ok(Some(tab_id))` for `new`, `Ok(None)` for close.
    fn tab_action(
        &self,
        scope: &AccessScope,
        action: &str,
        space_id: Option<&str>,
        tab_id: Option<u32>,
        mode: &str,
    ) -> Result<Option<u32>, AccessError> {
        let _ = (scope, action, space_id, tab_id, mode);
        Err(AccessError::denied("access provider not wired"))
    }
}

/// Fail-closed provider used until I attaches the real one.
pub struct DenyAllAccess;
impl AccessProvider for DenyAllAccess {
    fn current(&self, _s: &AccessScope) -> bool {
        false
    }
    fn snapshot(&self, _s: &AccessScope) -> Result<TabSnapshot, AccessError> {
        Err(AccessError::denied("remote access scope is not wired"))
    }
    fn authorize_pty(&self, _s: &AccessScope, _p: u32) -> Result<(), AccessError> {
        Err(AccessError::denied("remote access scope is not wired"))
    }
}

/// Fresh 128-bit monitor document nonce, hex encoded (32 chars).
pub fn mint_document_nonce() -> String {
    let mut b = [0u8; 16];
    if getrandom::fill(&mut b).is_err() {
        let t = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        b[..16].copy_from_slice(&t.to_le_bytes()[..16.min(16)]);
    }
    b.iter().map(|x| format!("{x:02x}")).collect()
}

pub fn valid_document_nonce(s: &str) -> bool {
    s.len() == 32 && s.bytes().all(|c| c.is_ascii_hexdigit())
}

#[derive(Clone)]
struct DocBind {
    device_id: String,
    grant_epoch: u64,
    delivered_version: u64,
}

/// Binds monitor document nonces to (device, grant_epoch) on first use and
/// tracks the last delivered snapshot version per document. Expires on
/// disconnect via `expire`.
#[derive(Default)]
pub struct DocumentRegistry {
    inner: Mutex<HashMap<String, DocBind>>,
}

impl DocumentRegistry {
    pub fn bind(&self, doc: &str, device: &str, epoch: u64) -> bool {
        if !valid_document_nonce(doc) {
            return false;
        }
        let mut g = self.inner.lock().unwrap();
        match g.get(doc) {
            Some(b) => b.device_id == device && b.grant_epoch == epoch,
            None => {
                g.insert(
                    doc.into(),
                    DocBind {
                        device_id: device.into(),
                        grant_epoch: epoch,
                        delivered_version: 0,
                    },
                );
                true
            }
        }
    }
    pub fn note_delivered(&self, doc: &str, version: u64) {
        if let Some(b) = self.inner.lock().unwrap().get_mut(doc) {
            b.delivered_version = version;
        }
    }
    pub fn delivered(&self, doc: &str) -> Option<u64> {
        self.inner
            .lock()
            .unwrap()
            .get(doc)
            .map(|b| b.delivered_version)
    }
    pub fn expire(&self, doc: &str) {
        self.inner.lock().unwrap().remove(doc);
    }
    pub fn invalidate_device(&self, device: &str) {
        self.inner
            .lock()
            .unwrap()
            .retain(|_, b| b.device_id != device);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn nonce_shape_and_binding() {
        let n = mint_document_nonce();
        assert!(valid_document_nonce(&n));
        assert!(!valid_document_nonce("x"));
        let r = DocumentRegistry::default();
        assert!(r.bind(&n, "dev1", 1));
        assert!(r.bind(&n, "dev1", 1));
        assert!(!r.bind(&n, "dev2", 1));
        assert!(!r.bind(&n, "dev1", 2));
        r.note_delivered(&n, 7);
        assert_eq!(r.delivered(&n), Some(7));
        r.expire(&n);
        assert_eq!(r.delivered(&n), None);
    }
    #[test]
    fn deny_all_is_fail_closed() {
        let s = AccessScope {
            device_id: "d".into(),
            tab: String::new(),
            session_id: String::new(),
            document_id: "x".into(),
            grant_epoch: 0,
            space_ids: BTreeSet::new(),
        };
        assert!(!DenyAllAccess.current(&s));
        assert!(DenyAllAccess.snapshot(&s).is_err());
        assert!(DenyAllAccess.authorize_pty(&s, 1).is_err());
    }
}
