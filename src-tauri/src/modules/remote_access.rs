//! Integrator-owned `AccessProvider` for web_remote (P2-B handoff).
//!
//! Builds scoped snapshots from `WorkspaceService::pane_snapshot` +
//! live `PtyState` sessions, verifies device/grant against the device
//! store, and authorizes PTYs only inside the scope's spaces.

use std::collections::BTreeSet;
use std::sync::Arc;

use tauri::Manager;

use super::pty::PtyState;
use super::web_remote::access::{AccessError, AccessProvider, AccessScope};
use super::web_remote::tabs::{RemotePane, RemoteTab, RemoteTabEntry, RemoteWorkspace, TabSnapshot};
use super::web_remote::WebRemoteState;
use super::workspace_state::WorkspaceService;

pub fn web_remote_state() -> WebRemoteState {
    WebRemoteState::default()
}

pub fn attach(app: &tauri::AppHandle) {
    let state = app.state::<WebRemoteState>();
    state.attach_access(Arc::new(SolidAccess(app.clone())));
}

pub struct SolidAccess(pub tauri::AppHandle);

fn env_key(env: &terax_state::workspace::WorkspaceEnv) -> RemoteWorkspace {
    match env {
        terax_state::workspace::WorkspaceEnv::Local => RemoteWorkspace {
            key: "local".into(),
            label: "Local".into(),
        },
        terax_state::workspace::WorkspaceEnv::Wsl { distro } => RemoteWorkspace {
            key: format!("wsl:{distro}"),
            label: format!("WSL: {distro}"),
        },
        terax_state::workspace::WorkspaceEnv::Ssh { host } => RemoteWorkspace {
            key: format!("ssh:{host}"),
            label: format!("SSH: {host}"),
        },
    }
}

impl SolidAccess {
    fn snapshot_for(&self, scope: &AccessScope) -> Result<TabSnapshot, AccessError> {
        let (_, projections) = self
            .0
            .state::<WorkspaceService>()
            .pane_snapshot()
            .map_err(|e| AccessError::denied(&e.message))?;
        let pty = self.0.state::<PtyState>();
        // Group projections by space/tab; filter to scope spaces (empty scope = deny all).
        let mut tabs: Vec<RemoteTabEntry> = Vec::new();
        let mut seen: Vec<(String, u32)> = Vec::new();
        for proj in &projections {
            let space_id = proj.pane.space_id.0.clone();
            if !scope.space_ids.contains(&space_id) {
                continue;
            }
            let key = (space_id.clone(), proj.tab_id);
            let pty_id = proj.target.as_ref().map(|t| t.pty_id);
            let live = pty_id.filter(|id| pty.session_handle(*id).is_some());
            if !seen.contains(&key) {
                seen.push(key.clone());
                tabs.push(RemoteTabEntry {
                    window: "main".into(),
                    tab: RemoteTab {
                        id: proj.tab_id,
                        title: format!("Tab {}", proj.tab_id),
                        kind: "terminal".into(),
                        space_id: Some(space_id.clone()),
                        workspace: None,
                        space_name: None,
                        space_color: None,
                        cwd: None,
                        mode: Some("terminal".into()),
                        panes: Vec::new(),
                        agent: None,
                    },
                });
            }
            if let Some(entry) = tabs.iter_mut().find(|e| {
                e.tab.space_id.as_deref() == Some(&space_id) && e.tab.id == proj.tab_id
            }) {
                entry.tab.panes.push(RemotePane {
                    leaf_id: proj.leaf_id,
                    pty_id: live,
                    active: true,
                });
            }
            let _ = key;
        }
        // Version from the tab registry's current build (monotonic), so
        // document/version checks downstream can tell a stale snapshot
        // from a fresh one. Never a fixed constant.
        let version = self
            .0
            .state::<WebRemoteState>()
            .scoped_snapshot_version();
        Ok(TabSnapshot { version, tabs })
    }

    fn device_ok(&self, scope: &AccessScope) -> bool {
        let store = self.0.state::<WebRemoteState>().devices();
        // Paired device whose current grant epoch equals the scope's:
        // a grant change or revocation bumps the epoch, so scopes minted
        // under an older epoch stop being current immediately.
        store.device_epoch_ok(&scope.device_id, scope.grant_epoch)
    }
}

impl AccessProvider for SolidAccess {
    fn current(&self, scope: &AccessScope) -> bool {
        if scope.space_ids.is_empty() {
            return false;
        }
        self.device_ok(scope)
    }

    fn snapshot(&self, scope: &AccessScope) -> Result<TabSnapshot, AccessError> {
        if !self.current(scope) {
            return Err(AccessError::denied("device grant is not current"));
        }
        self.snapshot_for(scope)
    }

    fn authorize_pty(&self, scope: &AccessScope, pty_id: u32) -> Result<(), AccessError> {
        if !self.current(scope) {
            return Err(AccessError::denied("device grant is not current"));
        }
        let snap = self.snapshot_for(scope)?;
        let ok = snap
            .tabs
            .iter()
            .flat_map(|t| t.tab.panes.iter())
            .any(|p| p.pty_id == Some(pty_id));
        if ok {
            Ok(())
        } else {
            Err(AccessError::denied("PTY is outside the granted spaces"))
        }
    }
}

/// Scoped snapshot helper used by tabs_stream wiring in `lib.rs` setup.
pub fn scoped_snapshot(app: &tauri::AppHandle, scope: &AccessScope) -> Result<TabSnapshot, AccessError> {
    SolidAccess(app.clone()).snapshot(scope)
}

pub fn spaces_for_scope(spaces: &[String]) -> BTreeSet<String> {
    spaces.iter().cloned().collect()
}
