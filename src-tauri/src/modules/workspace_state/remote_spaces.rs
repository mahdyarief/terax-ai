//! Scoped space management for a paired browser (`workspace_command`
//! `renameSpace` / `reorderSpaces` / `createSpace`). Modelled on
//! `remote_open_tab`: validate under the grant, apply, publish, autosave.

use std::collections::BTreeSet;

use tauri::{AppHandle, Manager as _};
use terax_state::workspace::close::{ClosePolicy, CloseTarget};
use terax_state::workspace::{Stamp, WorkspaceCommand, WorkspaceEnv, WorkspaceError};

use super::{now, view_bytes, Session, WorkspaceService};
use crate::modules::state_stream::StateStream;
use crate::modules::web_remote::access::{AccessError, AccessScope};
use crate::modules::web_remote::WebRemoteState;

/// The gap among all of a space's tabs for a gap among the ones `/app/`
/// sees (`visible`, in order, as indexes into the full list).
pub(crate) fn full_gap(visible: &[usize], gap: usize) -> Option<usize> {
    match visible.get(gap) {
        Some(&index) => Some(index),
        None if gap == visible.len() => visible.last().map(|&last| last + 1),
        None => None,
    }
}

/// `1..=64` chars after trim, no control characters.
pub(crate) fn remote_name(name: &str) -> Result<String, AccessError> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 64 || trimmed.chars().any(char::is_control) {
        return Err(AccessError::invalid_request("invalid space name"));
    }
    Ok(trimmed.to_string())
}

/// Full order from the granted subset: ungranted ids keep their slot,
/// granted slots take the next requested id. `requested` must be exactly
/// {granted ∩ live}, without duplicates.
pub(crate) fn reorder_full(
    live: &[String],
    granted: &BTreeSet<String>,
    requested: &[String],
) -> Result<Vec<String>, AccessError> {
    let granted_live: BTreeSet<&str> = live
        .iter()
        .map(String::as_str)
        .filter(|id| granted.contains(*id))
        .collect();
    let requested_set: BTreeSet<&str> = requested.iter().map(String::as_str).collect();
    if requested_set.len() != requested.len() || requested_set != granted_live {
        return Err(AccessError::invalid_request(
            "orderedIds must list exactly the granted spaces",
        ));
    }
    let mut next = requested.iter();
    Ok(live
        .iter()
        .map(|id| {
            if granted.contains(id) {
                next.next().cloned().unwrap_or_else(|| id.clone())
            } else {
                id.clone()
            }
        })
        .collect())
}

fn apply_error(error: WorkspaceError) -> AccessError {
    match error {
        WorkspaceError::UnknownSpace | WorkspaceError::UnknownTab => {
            AccessError::not_found("No such space.")
        }
        other => AccessError::new("workspace_unavailable", &format!("{other:?}")),
    }
}

impl WorkspaceService {
    pub(crate) fn remote_rename_space(
        &self,
        app: &AppHandle,
        scope: &AccessScope,
        space_id: &str,
        name: &str,
        expected_stamp: &Stamp,
    ) -> Result<(), AccessError> {
        if !scope.space_ids.contains(space_id) {
            return Err(AccessError::not_found("space not granted"));
        }
        let name = remote_name(name)?;
        let service = self.clone();
        self.with_session_access(|session: &mut Session| {
            if &session.stamp != expected_stamp {
                return Err(AccessError::stale_revision("Workspace changed."));
            }
            let before = view_bytes(&session.model);
            session
                .model
                .apply(
                    WorkspaceCommand::RenameSpace {
                        space_id: space_id.to_string(),
                        name,
                    },
                    now(),
                )
                .map_err(apply_error)?;
            if session
                .commit_publish(&app.state::<StateStream>(), &[space_id.to_string()], &before)
                .map_err(|e| AccessError::new("workspace_unavailable", &e))?
            {
                service.changed(session);
            }
            Ok(())
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn remote_set_orchestration(
        &self,
        app: &AppHandle,
        scope: &AccessScope,
        space_id: &str,
        enabled: bool,
        expected_revision: u32,
        activation_epoch: u32,
        expected_stamp: &Stamp,
    ) -> Result<(), AccessError> {
        if !scope.space_ids.contains(space_id) {
            return Err(AccessError::not_found("space not granted"));
        }
        let service = self.clone();
        self.with_session_access(|session: &mut Session| {
            if session.stamp.boot_id != expected_stamp.boot_id {
                return Err(AccessError::stale_revision("stale_context"));
            }
            let manage = app
                .state::<WebRemoteState>()
                .devices()
                .orchestration_grant(&scope.device_id, scope.grant_epoch, space_id)
                .is_some_and(|grant| grant.manage);
            if !manage {
                return Err(AccessError::denied("manage permission required"));
            }
            let before = view_bytes(&session.model);
            session
                .model
                .apply(
                    WorkspaceCommand::SetOrchestration {
                        space_id: space_id.to_owned(),
                        enabled,
                        expected_revision,
                        activation_epoch,
                    },
                    now(),
                )
                .map_err(|error| match error {
                    WorkspaceError::InvalidValue => {
                        AccessError::stale_revision("stale_context")
                    }
                    other => apply_error(other),
                })?;
            if session
                .commit_publish(&app.state::<StateStream>(), &[space_id.to_string()], &before)
                .map_err(|e| AccessError::new("workspace_unavailable", &e))?
            {
                service.changed(session);
            }
            Ok(())
        })
    }

    pub(crate) fn remote_set_space_root(
        &self,
        app: &AppHandle,
        scope: &AccessScope,
        space_id: &str,
        root: Option<String>,
        expected_stamp: &Stamp,
    ) -> Result<(), AccessError> {
        if !scope.space_ids.contains(space_id) {
            return Err(AccessError::not_found("space not granted"));
        }
        let service = self.clone();
        self.with_session_access(|session| {
            if &session.stamp != expected_stamp {
                return Err(AccessError::stale_revision("Workspace changed."));
            }
            let before = view_bytes(&session.model);
            session
                .model
                .apply(
                    WorkspaceCommand::SetSpaceRoot {
                        space_id: space_id.to_string(),
                        root,
                    },
                    now(),
                )
                .map_err(apply_error)?;
            if session
                .commit_publish(&app.state::<StateStream>(), &[space_id.to_string()], &before)
                .map_err(|e| AccessError::new("workspace_unavailable", &e))?
            {
                service.changed(session);
            }
            Ok(())
        })
    }

    pub(crate) fn remote_retarget_path(
        &self,
        app: &AppHandle,
        scope: &AccessScope,
        env: WorkspaceEnv,
        from: &str,
        to: &str,
        expected_stamp: &Stamp,
    ) -> Result<(), AccessError> {
        use terax_state::workspace::WorkspaceCommand;
        let service = self.clone();
        self.with_session_access(|session: &mut Session| {
            if &session.stamp != expected_stamp {
                return Err(AccessError::stale_revision("Workspace changed."));
            }
            let command = WorkspaceCommand::RetargetPath {
                env: env.clone(),
                from: from.to_string(),
                to: to.to_string(),
            };
            let affected = session.model.affected_spaces(&command);
            for sid in &affected {
                if !scope.space_ids.contains(sid) {
                    return Err(AccessError::not_found("space not granted"));
                }
            }
            let before = view_bytes(&session.model);
            session
                .model
                .apply(command, now())
                .map_err(apply_error)?;
            if session
                .commit_publish(&app.state::<StateStream>(), &affected, &before)
                .map_err(|e| AccessError::new("workspace_unavailable", &e))?
            {
                service.changed(session);
            }
            Ok(())
        })
    }

    pub(crate) fn remote_reorder_spaces(
        &self,
        app: &AppHandle,
        scope: &AccessScope,
        ordered_ids: &[String],
        expected_stamp: &Stamp,
    ) -> Result<(), AccessError> {
        let service = self.clone();
        self.with_session_access(|session: &mut Session| {
            if &session.stamp != expected_stamp {
                return Err(AccessError::stale_revision("Workspace changed."));
            }
            let live: Vec<String> = session
                .model
                .spaces()
                .iter()
                .map(|space| space.meta.id.clone())
                .collect();
            let full = reorder_full(&live, &scope.space_ids, ordered_ids)?;
            let before = view_bytes(&session.model);
            session
                .model
                .apply(
                    WorkspaceCommand::ReorderSpaces {
                        ordered_ids: full.clone(),
                    },
                    now(),
                )
                .map_err(apply_error)?;
            if session
                .commit_publish(&app.state::<StateStream>(), &full, &before)
                .map_err(|e| AccessError::new("workspace_unavailable", &e))?
            {
                service.changed(session);
            }
            Ok(())
        })
    }

    /// Whether the page `label` shows a space. On a headless host a page that
    /// shows none takes main's, which nobody sees there.
    pub(crate) fn remote_host_spaces(
        &self,
        app: &AppHandle,
        scope: &AccessScope,
        label: &str,
        headless: bool,
    ) -> Result<bool, AccessError> {
        self.with_session_access(|session| {
            let hosted = session
                .model
                .spaces()
                .iter()
                .any(|s| s.meta.window() == label && scope.space_ids.contains(&s.meta.id));
            if hosted || !headless {
                return Ok(hosted);
            }
            let before = view_bytes(&session.model);
            let ids = session.model.host_main_spaces(label, |id| scope.space_ids.contains(id));
            if ids.is_empty() {
                return Ok(false);
            }
            if session
                .commit_publish(&app.state::<StateStream>(), &ids, &before)
                .map_err(|e| AccessError::new("workspace_unavailable", &e))?
            {
                self.changed(session);
            }
            Ok(true)
        })
    }

    /// Returns the page's spaces to main, or how many tabs hold it back.
    pub(crate) fn remote_leave_page(&self, app: &AppHandle, label: &str) -> Result<u32, AccessError> {
        self.with_session_access(|session| {
            let before = view_bytes(&session.model);
            let ids = match session.model.leave_page(label) {
                Ok(ids) => ids,
                Err(stay) => return Ok(stay),
            };
            if session
                .commit_publish(&app.state::<StateStream>(), &ids, &before)
                .map_err(|e| AccessError::new("workspace_unavailable", &e))?
            {
                self.changed(session);
            }
            Ok(0)
        })
    }

    /// Applies `CreateSpace` at a root the caller has already confined under a
    /// granted space, then adds the new space to the device's grants without
    /// bumping its epoch, so the creating session stays alive.
    pub(crate) fn remote_create_space(
        &self,
        app: &AppHandle,
        scope: &AccessScope,
        name: &str,
        (root, env): (&str, WorkspaceEnv),
        label: &str,
        expected_stamp: Option<&Stamp>,
    ) -> Result<(String, u64), AccessError> {
        let name = remote_name(name)?;
        let service = self.clone();
        let space_id = self.with_session_access(|session: &mut Session| {
            if expected_stamp.is_some_and(|stamp| stamp != &session.stamp) {
                return Err(AccessError::stale_revision("Workspace changed."));
            }
            let before_ids: BTreeSet<String> = session
                .model
                .spaces()
                .iter()
                .map(|space| space.meta.id.clone())
                .collect();
            let before = view_bytes(&session.model);
            session
                .model
                .apply_for_browser(
                    WorkspaceCommand::CreateSpace {
                        name,
                        root: Some(root.to_string()),
                        env,
                    },
                    now(),
                )
                .map_err(apply_error)?;
            let new_id = session
                .model
                .spaces()
                .iter()
                .map(|space| space.meta.id.clone())
                .find(|id| !before_ids.contains(id))
                .ok_or_else(|| AccessError::new("workspace_unavailable", "Space was not created"))?;
            // A space belongs to the page that made it.
            if let Some(space) = session.model.spaces_mut().iter_mut().find(|s| s.meta.id == new_id) {
                space.meta.view = Some(label.to_string());
            }
            if session
                .commit_publish(&app.state::<StateStream>(), std::slice::from_ref(&new_id), &before)
                .map_err(|e| AccessError::new("workspace_unavailable", &e))?
            {
                service.changed(session);
            }
            Ok(new_id)
        })?;
        app
            .state::<WebRemoteState>()
            .devices()
            .add_space(&scope.device_id, &space_id, scope.grant_epoch)
            .map_err(|error| {
                if error.starts_with("stale_epoch") {
                    AccessError::grant_changed()
                } else if error.starts_with("unknown_device") {
                    AccessError::unauthenticated()
                } else {
                    AccessError::new("workspace_unavailable", &error)
                }
            })?;
        log::info!(
            "remote createSpace device={} space={}",
            scope.device_id,
            space_id
        );
        Ok((space_id, scope.grant_epoch))
    }

    pub(crate) fn remote_remove_space<R: tauri::Runtime>(
        &self,
        app: &tauri::AppHandle<R>,
        scope: &AccessScope,
        space_id: &str,
        expected_stamp: &Stamp,
    ) -> Result<serde_json::Value, AccessError> {
        if !scope.space_ids.contains(space_id) {
            return Err(AccessError::not_found("space not granted"));
        }
        // Validate the grant epoch before touching anything, so a stale
        // scope fails without deleting the space.
        app.state::<crate::modules::web_remote::WebRemoteState>()
            .devices()
            .assign_checked(&scope.device_id, scope.grant_epoch, scope.space_ids.clone())
            .map_err(|error| {
                if error.starts_with("stale_epoch") {
                    AccessError::grant_changed()
                } else {
                    AccessError::new("workspace_unavailable", &error)
                }
            })?;
        let ptys = app.state::<crate::modules::pty::PtyState>();
        let policy = ClosePolicy {
            confirm_running_terminal: true,
        };
        // Apply.
        let service = self.clone();
        let outcome = self.with_session_access(|session| {
            if &session.stamp != expected_stamp {
                return Err(AccessError::stale_revision("Workspace changed."));
            }
            let mut plan = session
                .model
                .close_plan(
                    CloseTarget::Space {
                        space_id: space_id.to_string(),
                    },
                    policy,
                    |leaf| ptys.pane_has_process("main", leaf),
                )
                .map_err(|error| match error {
                    WorkspaceError::LastSpace => {
                        AccessError::invalid_request("last space cannot be removed")
                    }
                    other => AccessError::new("workspace_unavailable", &format!("{other:?}")),
                })?;
            plan.base = Some(session.stamp.clone());
            let before = view_bytes(&session.model);
            let outcome = session
                .model
                .apply_close(plan, policy, |leaf| ptys.pane_has_process("main", leaf))
                .map_err(|error| match error {
                    WorkspaceError::LastSpace => {
                        AccessError::invalid_request("last space cannot be removed")
                    }
                    other => AccessError::new("workspace_unavailable", &format!("{other:?}")),
                })?;
            if session
                .commit_publish(&app.state::<StateStream>(), &outcome.affected_space_ids, &before)
                .map_err(|e| AccessError::new("workspace_unavailable", &e))?
            {
                service.changed(session);
            }
            Ok(outcome)
        })?;
        for leaf in outcome.dispose_leaf_ids {
            ptys.stop_leaf("main", leaf);
        }
        // Update device grant: remove space from granted set without bumping
        // the epoch, so the deleting session stays alive. Revocation from the
        // desktop still bumps the epoch via assign_checked and disconnects.
        app.state::<WebRemoteState>()
            .devices()
            .remove_space(&scope.device_id, space_id, scope.grant_epoch)
            .map_err(|error| {
                if error.starts_with("stale_epoch") {
                    AccessError::grant_changed()
                } else if error.starts_with("unknown_device") {
                    AccessError::unauthenticated()
                } else {
                    AccessError::new("workspace_unavailable", &error)
                }
            })?;
        log::info!(
            "remote removeSpace device={} space={}",
            scope.device_id,
            space_id
        );
        Ok(serde_json::Value::Null)
    }

    /// Opens a tab in a granted space for `/app/`, as the desktop's `+`
    /// menu does. The caller has already checked the grant and the path.
    pub(crate) fn remote_open_scoped_tab(
        &self,
        app: &AppHandle,
        space_id: &str,
        tab: terax_state::workspace::OpenTab,
        activate: bool,
        expected_stamp: &Stamp,
    ) -> Result<Option<u32>, AccessError> {
        let service = self.clone();
        self.with_session_access(|session: &mut Session| {
            if &session.stamp != expected_stamp {
                return Err(AccessError::stale_revision("Workspace changed."));
            }
            let before = view_bytes(&session.model);
            let id = session
                .model
                .apply_for_browser(
                    WorkspaceCommand::OpenTab {
                        space_id: space_id.to_string(),
                        tab,
                        activate,
                    },
                    now(),
                )
                .map_err(apply_error)?;
            if session
                .commit_publish(&app.state::<StateStream>(), &[space_id.to_string()], &before)
                .map_err(|e| AccessError::new("workspace_unavailable", &e))?
            {
                service.changed(session);
            }
            Ok(id)
        })
    }

    /// Opens an agent group at the space root for `/app/`'s Agents launcher.
    pub(crate) fn remote_open_agent_group(
        &self,
        app: &AppHandle,
        scope: &AccessScope,
        space_id: &str,
        title: &str,
        instances: u8,
        expected_stamp: &Stamp,
    ) -> Result<u32, AccessError> {
        if !scope.space_ids.contains(space_id) {
            return Err(AccessError::not_found("No such workspace."));
        }
        let service = self.clone();
        self.with_session_access(|session: &mut Session| {
            if &session.stamp != expected_stamp {
                return Err(AccessError::stale_revision("Workspace changed."));
            }
            let cwd = session
                .model
                .spaces()
                .iter()
                .find(|space| space.meta.id == space_id)
                .ok_or_else(|| AccessError::not_found("No such workspace."))?
                .meta
                .root
                .clone();
            let before = view_bytes(&session.model);
            let id = session
                .model
                .apply_for_browser(
                    WorkspaceCommand::OpenTab {
                        space_id: space_id.to_string(),
                        activate: true,
                        tab: terax_state::workspace::OpenTab::AgentGroup {
                            cwd,
                            title: title.to_string(),
                            instances,
                        },
                    },
                    now(),
                )
                .map_err(apply_error)?
                .ok_or_else(|| AccessError::new("workspace_unavailable", "Tab was not created"))?;
            if session
                .commit_publish(&app.state::<StateStream>(), &[space_id.to_string()], &before)
                .map_err(|e| AccessError::new("workspace_unavailable", &e))?
            {
                service.changed(session);
            }
            Ok(id)
        })
    }

    /// Moves a tab within its space for `/app/`, whose gap counts only the
    /// tabs it sees.
    pub(crate) fn remote_reorder_tab(
        &self,
        app: &AppHandle,
        scope: &AccessScope,
        tab_id: u32,
        gap: usize,
        expected_stamp: &Stamp,
    ) -> Result<(), AccessError> {
        let full = self.with_session_access(|session: &mut Session| {
            let space = session
                .model
                .spaces()
                .iter()
                .filter(|space| scope.space_ids.contains(space.meta.id.as_str()))
                .find(|space| space.tabs.iter().any(|tab| tab.id == tab_id))
                .ok_or_else(|| AccessError::not_found("tab not in granted space"))?;
            let visible: Vec<usize> = space
                .tabs
                .iter()
                .enumerate()
                .filter(|(_, tab)| super::remote_visible(&tab.kind))
                .map(|(index, _)| index)
                .collect();
            full_gap(&visible, gap).ok_or_else(|| AccessError::invalid_request("invalid gap"))
        })?;
        let gap = i32::try_from(full).map_err(|_| AccessError::invalid_request("invalid gap"))?;
        self.remote_edit_tab(
            app,
            scope,
            tab_id,
            WorkspaceCommand::ReorderTabByGap { tab_id, gap },
            expected_stamp,
        )
    }

    /// Applies a per-tab edit from `/app/` (dirty flag, preview URL,
    /// Markdown view, language, pin) to a tab it can see in a granted space.
    /// Applies `SetAiDiffStatus` for a diff tab whose approval id lives in a
    /// granted space. Diff tabs are visible in `/app/`, but their content is
    /// served through the `workspace-diff:<tab>` topic, so this still bypasses
    /// the generic tab edit path.
    pub(crate) fn remote_set_ai_diff_status(
        &self,
        app: &AppHandle,
        scope: &AccessScope,
        approval_id: &str,
        status: terax_state::workspace::AiDiffStatus,
        expected_stamp: &Stamp,
    ) -> Result<(), AccessError> {
        let service = self.clone();
        self.with_session_access(|session| {
            if &session.stamp != expected_stamp {
                return Err(AccessError::stale_revision("Workspace changed."));
            }
            let space_id = session
                .model
                .spaces()
                .iter()
                .filter(|space| scope.space_ids.contains(&space.meta.id))
                .find(|space| {
                    space.tabs.iter().any(|tab| {
                        matches!(
                            &tab.kind,
                            terax_state::workspace::TabKind::AiDiff {
                                approval_id: candidate,
                                ..
                            } if candidate == approval_id
                        )
                    })
                })
                .map(|space| space.meta.id.clone())
                .ok_or_else(|| AccessError::not_found("tab not in granted space"))?;
            let command = WorkspaceCommand::SetAiDiffStatus {
                approval_id: approval_id.to_string(),
                status,
            };
            let affected = session.model.affected_spaces(&command);
            for sid in &affected {
                if !scope.space_ids.contains(sid) {
                    return Err(AccessError::not_found("space not granted"));
                }
            }
            let before = view_bytes(&session.model);
            session.model.apply(command, now()).map_err(apply_error)?;
            if session
                .commit_publish(&app.state::<StateStream>(), &affected, &before)
                .map_err(|e| AccessError::new("workspace_unavailable", &e))?
            {
                service.changed(session);
            }
            let _ = space_id;
            Ok(())
        })
    }

    pub(crate) fn remote_edit_tab(
        &self,
        app: &AppHandle,
        scope: &AccessScope,
        tab_id: u32,
        command: WorkspaceCommand,
        expected_stamp: &Stamp,
    ) -> Result<(), AccessError> {
        let service = self.clone();
        self.with_session_access(|session: &mut Session| {
            if &session.stamp != expected_stamp {
                return Err(AccessError::stale_revision("Workspace changed."));
            }
            let space_id = session
                .model
                .spaces()
                .iter()
                .filter(|space| scope.space_ids.contains(space.meta.id.as_str()))
                .find(|space| {
                    space
                        .tabs
                        .iter()
                        .any(|tab| tab.id == tab_id && super::remote_visible(&tab.kind))
                })
                .map(|space| space.meta.id.to_string())
                .ok_or_else(|| AccessError::not_found("tab not in granted space"))?;
            let before = view_bytes(&session.model);
            session.model.apply(command, now()).map_err(apply_error)?;
            if session
                .commit_publish(&app.state::<StateStream>(), &[space_id], &before)
                .map_err(|e| AccessError::new("workspace_unavailable", &e))?
            {
                service.changed(session);
            }
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn session(path: PathBuf) -> Session {
        let mut model = terax_state::workspace::Workspace::new();
        terax_state::workspace::persistence::boot_workspace(
            &mut model,
            terax_state::workspace::persistence::BootOptions {
                explicit_launch_dir: Some("/launch".into()),
                launch_dir: None,
                home: None,
                restored_home: None,
                default_env: WorkspaceEnv::Local,
                now: 1.0,
            },
        )
        .unwrap();
        Session {
            model,
            path,
            pending_plans: Default::default(),
            generation: 1,
            saved: 0,
            deadline: std::time::Instant::now(),
            scheduled: false,
            published_diffs: std::collections::HashSet::new(),
            stamp: terax_state::workspace::Stamp::new(terax_state::workspace::BootId("test-boot".into())),
        }
    }

    #[test]
    fn app_gap_maps_past_hidden_tabs() {
        // Full list: 0 visible, 1 private, 2 visible, 3 private.
        let visible = [0, 2];
        assert_eq!(full_gap(&visible, 0), Some(0));
        assert_eq!(full_gap(&visible, 1), Some(2));
        assert_eq!(full_gap(&visible, 2), Some(3));
        assert_eq!(full_gap(&visible, 3), None);
        assert_eq!(full_gap(&[], 0), None);
    }

    fn ids(values: &[&str]) -> Vec<String> {
        values.iter().map(|v| v.to_string()).collect()
    }

    #[test]
    fn reorder_must_list_exactly_granted() {
        let live = ids(&["a", "b", "c", "d"]);
        let granted: BTreeSet<String> = ids(&["a", "c"]).into_iter().collect();
        // Missing one granted, extra ungranted, duplicate -> all invalid.
        let err = reorder_full(&live, &granted, &ids(&["a"])).unwrap_err();
        assert_eq!(err.code, "invalid_request");
        let err = reorder_full(&live, &granted, &ids(&["a", "b", "c"])).unwrap_err();
        assert_eq!(err.code, "invalid_request");
        let err = reorder_full(&live, &granted, &ids(&["a", "a"])).unwrap_err();
        assert_eq!(err.code, "invalid_request");
    }

    #[test]
    fn reorder_keeps_ungranted_slots() {
        let live = ids(&["a", "b", "c", "d"]);
        let granted: BTreeSet<String> = ids(&["a", "c"]).into_iter().collect();
        let full = reorder_full(&live, &granted, &ids(&["c", "a"])).unwrap();
        assert_eq!(full, ids(&["c", "b", "a", "d"]));
    }

    #[test]
    fn remote_remove_space_stale_epoch_deletes_nothing() {
        use crate::modules::web_remote::WebRemoteState;
        use crate::modules::pty::PtyState;
        use crate::modules::state_stream::StateStream;
        use crate::modules::web_remote::access::AccessScope;
        use tauri::test::{mock_builder, mock_context, noop_assets};
        use terax_state::workspace::{BootId, Stamp, WorkspaceCommand, WorkspaceEnv};

        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("ws.json");
        let mut sess = session(path.clone());
        // Add a second space so removal is not "last space".
        sess.model
            .apply(
                WorkspaceCommand::CreateSpace {
                    name: "Other".into(),
                    root: None,
                    env: WorkspaceEnv::Local,
                },
                2.0,
            )
            .unwrap();
        let space_id = sess.model.spaces()[0].meta.id.clone();
        let stamp = sess.stamp.clone();

        let service = WorkspaceService::default();
        *service.0.session.lock().unwrap() = Some(sess);

        let web_state = WebRemoteState::default();
        let (device, _) = web_state
            .devices()
            .add_with_grant_and_spaces(
                "phone",
                crate::modules::web_remote::Grant::ALL,
                std::collections::BTreeSet::from([space_id.clone()]),
            );

        let app = mock_builder()
            .manage(service.clone())
            .manage(web_state)
            .manage(StateStream::default())
            .manage(PtyState::default())
            .build(mock_context(noop_assets()))
            .unwrap();

        let scope = AccessScope {
            device_id: device.id.clone(),
            tab: String::new(),
            session_id: String::new(),
            document_id: String::new(),
            grant_epoch: 0, // stale
            space_ids: std::collections::BTreeSet::from([space_id.clone()]),
        };
        let err = service
            .remote_remove_space(app.handle(), &scope, &space_id, &stamp)
            .unwrap_err();
        assert_eq!(err.code, "grant_changed");
        // space still present
        let present = service
            .with_session(|s| Ok(s.model.spaces().iter().any(|sp| sp.meta.id == space_id)))
            .unwrap();
        assert!(present);

        let scope_ok = AccessScope {
            device_id: device.id.clone(),
            tab: String::new(),
            session_id: String::new(),
            document_id: String::new(),
            grant_epoch: 1,
            space_ids: std::collections::BTreeSet::from([space_id.clone()]),
        };
        let result = service
            .remote_remove_space(app.handle(), &scope_ok, &space_id, &stamp)
            .unwrap();
        assert_eq!(result, serde_json::Value::Null);
        let present = service
            .with_session(|s| Ok(s.model.spaces().iter().any(|sp| sp.meta.id == space_id)))
            .unwrap();
        assert!(!present);
        // epoch rose
        let epoch = app
            .state::<WebRemoteState>()
            .devices()
            .authenticate("")
            .map(|c| c.grant_epoch);
        // device epoch via inventory
        let inv = app.state::<WebRemoteState>().devices().inventory();
        // Self-deletion keeps the grant epoch unchanged.
        assert_eq!(inv[0].grant_epoch, 1);
        let _ = epoch;
        let _ = Stamp::new(BootId("x".into()));
    }

    #[test]
    fn remote_close_tab_confirmation_contract() {
        use crate::modules::pty::PtyState;
        use crate::modules::state_stream::StateStream;
        use crate::modules::web_remote::WebRemoteState;
        use crate::modules::web_remote::access::AccessScope;
        use tauri::test::{mock_builder, mock_context, noop_assets};
        use terax_state::workspace::WorkspaceCommand;
        use tempfile::tempdir;

        let temp = tempdir().unwrap();
        let path = temp.path().join("ws.json");
        let mut sess = session(path.clone());
        // open a file so there is an editor tab
        let space_id = sess.model.spaces()[0].meta.id.clone();
        sess.model
            .apply(
                WorkspaceCommand::OpenTab {
                    space_id: space_id.clone(),
                    tab: terax_state::workspace::OpenTab::Editor {
                        path: "/launch/main.rs".to_owned(),
                        pin: true,
                    },
                    activate: true,
                },
                1.0,
            )
            .unwrap();
        let tab_id = sess.model.spaces()[0]
            .tabs
            .iter()
            .find(|t| matches!(t.kind, terax_state::workspace::TabKind::Editor { .. }))
            .unwrap()
            .id;
        sess.model
            .apply(WorkspaceCommand::SetEditorDirty { tab_id, dirty: true }, 0.0)
            .unwrap();
        let stamp = sess.stamp.clone();

        let service = WorkspaceService::default();
        *service.0.session.lock().unwrap() = Some(sess);

        let web_state = WebRemoteState::default();
        let (device, token) = web_state
            .devices()
            .add_with_grant_and_spaces(
                "phone",
                crate::modules::web_remote::Grant::ALL,
                std::collections::BTreeSet::from([space_id.clone()]),
            );
        let caller = web_state.devices().authenticate(&token).unwrap();
        let grant_epoch = caller.grant_epoch;

        let settings_dir = tempdir().unwrap();
        let settings_store = terax_state::settings_store::SettingsStore::load(settings_dir.path(), |_, _| {}).unwrap();
        let app = mock_builder()
            .manage(service.clone())
            .manage(web_state)
            .manage(StateStream::default())
            .manage(PtyState::default())
            .manage(settings_store)
            .build(mock_context(noop_assets()))
            .unwrap();

        let scope = AccessScope {
            device_id: device.id.clone(),
            tab: String::new(),
            session_id: String::new(),
            document_id: String::new(),
            grant_epoch,
            space_ids: std::collections::BTreeSet::from([space_id.clone()]),
        };

        // tab in a space not granted to the device is rejected even with confirmed
        let err = service
            .remote_close_tab(app.handle(), &scope, Some("space-other"), tab_id, &stamp, true)
            .unwrap_err();
        assert_eq!(err.code, "not_found");

        // without confirmed: rejected, tab remains
        let err = service
            .remote_close_tab(app.handle(), &scope, Some(&space_id), tab_id, &stamp, false)
            .unwrap_err();
        assert_eq!(err.code, "confirmation_required");
        let still_there = service
            .with_session(|s| Ok(s.model.spaces()[0].tabs.iter().any(|t| t.id == tab_id)))
            .unwrap();
        assert!(still_there);

        // with confirmed: closed
        service
            .remote_close_tab(app.handle(), &scope, Some(&space_id), tab_id, &stamp, true)
            .unwrap();
        let gone = !service
            .with_session(|s| Ok(s.model.spaces()[0].tabs.iter().any(|t| t.id == tab_id)))
            .unwrap();
        assert!(gone);
    }

    #[test]
    fn remote_name_trims_and_rejects_bad_names() {
        assert_eq!(remote_name("  Space 1 ").unwrap(), "Space 1");
        for bad in ["", "   ", &"x".repeat(65), "bad\nname"] {
            assert_eq!(remote_name(bad).unwrap_err().code, "invalid_request");
        }
        assert_eq!(remote_name(&"x".repeat(64)).unwrap().len(), 64);
    }
}
