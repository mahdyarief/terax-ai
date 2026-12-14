//! App-level `reconcile(app)` (brief: exact signature below).
//!
//! `pub(crate) async fn reconcile(app:&tauri::AppHandle)
//!     -> Result<Vec<PaneProjection>,LifecycleError>`
//!
//! A’s `pane_snapshot` does not exist yet in this worktree (checked:
//! `src-tauri/crates/terax-state/src/workspace/` has no `identity.rs`
//! and no `pane_snapshot`; `WorkspaceService::with_session` is
//! private). So until A lands this enumerates trusted owner records
//! plus live in-process sessions only (Windows/unsupported twin:
//! in-process only, never a hosted fallback). List once per host,
//! single-flight per profile+stamp, recheck after IO. When A lands,
//! I swaps the pane source for `pane_snapshot` behind this same
//! function — classify/stop logic in `reconcile.rs` is unchanged.

use std::collections::HashMap;

use tauri::Manager;

use super::reconcile::{
    BootId, DurableSpaceId, HostId, LifecycleError, PaneId, PaneKey, PaneProjection, PaneStatus,
    Stamp,
};
use super::PtyState;

pub const LOCAL_HOST: &str = "local";

/// Boot epoch for this process: duplicate boot under one rust process
/// must not mint a second epoch (single-flight key includes it).
fn boot_id(app: &tauri::AppHandle) -> String {
    use std::sync::OnceLock;
    static BOOT: OnceLock<String> = OnceLock::new();
    let _ = app;
    BOOT.get_or_init(|| format!("process-{}", std::process::id()))
        .clone()
}

pub(crate) async fn reconcile(
    app: &tauri::AppHandle,
) -> Result<Vec<PaneProjection>, LifecycleError> {
    let state = app.state::<PtyState>();
    let boot = boot_id(app);
    // Profile is out of scope for the local in-process twin; single-flight
    // key below still dedupes duplicate boot/reload calls in this process.
    let stamp = Stamp {
        boot_id: BootId(boot.clone()),
        rev: "0".into(),
    };
    if !state.reconcile_flight(&stamp) {
        // Single-flight: a concurrent/duplicate reconcile for this
        // stamp already ran (or is running); return current view
        // without enumerating hosts a second time.
        return Ok(state.current_projections());
    }
    // Enumerate once per host (here: the one local host) without
    // starting anything. Live = registered, unfinished in-process
    // session. No cwd/title/PID/label matching is used anywhere.
    let live: Vec<(u32, Option<u32>)> = state
        .sessions_snapshot()
        .into_iter()
        .filter(|(_, _, finished)| !finished)
        .map(|(id, leaf, _)| (id, leaf))
        .collect();
    let mut live_by_host: HashMap<HostId, Vec<super::reconcile::LiveShell>> = HashMap::new();
    live_by_host.insert(
        HostId(LOCAL_HOST.into()),
        live.iter()
            .map(|(id, _)| super::reconcile::LiveShell {
                app_pty_id: *id,
                exited: false,
            })
            .collect(),
    );
    let mut gens: HashMap<HostId, u64> = HashMap::new();
    gens.insert(HostId(LOCAL_HOST.into()), 0);
    for (host, gen) in state.host_generations() {
        gens.insert(HostId(host), gen);
    }
    // Pane source: trusted owner records (A snapshot swaps in here).
    let panes: Vec<PaneProjection> = state
        .owner_panes()
        .into_iter()
        .map(|pane| projection_for(&state, &pane, 0))
        .collect();
    let projected = state.reconcile_classify(&panes, &live_by_host, &gens);
    // Recheck stamp + owners after IO before committing.
    let fresh = Stamp {
        boot_id: BootId(boot),
        rev: stamp.rev.clone(),
    };
    state.recheck(&stamp, &fresh, &projected)?;
    Ok(projected)
}

/// Helpers kept on PtyState in `mod.rs` wrappers so this file stays the
/// single app-level entry. Small adapters over the pure core:
pub(crate) fn projection_for(state: &PtyState, pane: &PaneKey, leaf: u32) -> PaneProjection {
    let target = state.owner_target(pane);
    PaneProjection {
        pane: pane.clone(),
        tab_id: 0,
        leaf_id: leaf,
        target,
        status: PaneStatus::Disconnected,
    }
}

// Re-exports for tests in this module tree.
pub(crate) fn _ids(space: &str, pane: &str) -> (DurableSpaceId, PaneId) {
    (DurableSpaceId(space.into()), PaneId(pane.into()))
}
