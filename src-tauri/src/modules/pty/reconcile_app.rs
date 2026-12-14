//! App-level `reconcile(app)`.
//!
//! Uses `WorkspaceService::pane_snapshot` for the actual stamp and panes.
//! Enumerates live in-process sessions only; unverified targets are
//! `Disconnected`. Single-flight is serialized, then rechecked after IO.

use std::collections::HashMap;

use tauri::Manager;

use super::reconcile::{
    BootId, DurableSpaceId, HostId, LifecycleError, PaneId, PaneKey, PaneProjection, PaneStatus,
    Stamp,
};
use super::PtyState;

pub const LOCAL_HOST: &str = "local";

pub(crate) async fn reconcile(
    app: &tauri::AppHandle,
) -> Result<Vec<PaneProjection>, LifecycleError> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = LOCK.lock().unwrap();
    let state = app.state::<PtyState>();
    let (stamp, snapshot_panes) = app
        .state::<crate::modules::workspace_state::WorkspaceService>()
        .pane_snapshot()?;
    if !state.reconcile_flight(&stamp) {
        return Ok(state.current_projections());
    }
    let live: Vec<(u32, Option<u32>)> = state
        .sessions_snapshot()
        .into_iter()
        .filter(|(_, _, f)| !f)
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
    let projected = state.reconcile_classify(&snapshot_panes, &live_by_host, &gens);
    let (stamp2, _) = app
        .state::<crate::modules::workspace_state::WorkspaceService>()
        .pane_snapshot()?;
    state.recheck(&stamp, &stamp2, &projected)?;
    Ok(projected)
}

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

pub(crate) fn _ids(space: &str, pane: &str) -> (DurableSpaceId, PaneId) {
    (DurableSpaceId(space.into()), PaneId(pane.into()))
}
