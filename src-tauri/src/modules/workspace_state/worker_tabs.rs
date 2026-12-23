//! Prepare a background tab without exposing it to a renderer before PTY admission.
use super::*;

pub(super) struct StagedTab {
    pub model: Workspace,
    pub tab: TabId,
    pub leaf: u32,
    pub root: PathBuf,
}

/// The folder a worker starts in, checked for a local Space.
fn worker_root<'a>(model: &'a Workspace, space_id: &str) -> Result<&'a str, String> {
    let meta = &model
        .spaces()
        .iter()
        .find(|s| s.meta.id == space_id)
        .ok_or("unknown workspace")?
        .meta;
    if !meta.env.is_local() || model.is_remote_preserved(space_id) {
        return Err("worker requires a local workspace".into());
    }
    meta.root
        .as_deref()
        .filter(|p| Path::new(p).is_absolute())
        .ok_or_else(|| "worker requires an absolute workspace root".into())
}

/// The next task of a worker goes on in the tab it already has.
pub(super) fn again(
    original: &Workspace,
    space_id: &str,
    tab: TabId,
    leaf: u32,
) -> Result<StagedTab, String> {
    let root = worker_root(original, space_id)?.into();
    let (terminal, meta) = terminal_leaf(original, tab, leaf).ok_or("missing worker tab")?;
    if terminal.private || meta.id != space_id {
        return Err("worker tab is not in the target workspace".into());
    }
    Ok(StagedTab { model: original.clone(), tab, leaf, root })
}

impl StagedTab {
    /// A new process never gets the pane of the old one: its view, its rights
    /// and its session stay behind.
    pub(super) fn renew(&mut self) -> Result<(), String> {
        let cwd = Some(self.root.to_string_lossy().into_owned());
        self.leaf = self
            .model
            .renew_leaf(self.tab, self.leaf, cwd)
            .map_err(|e| format!("{e:?}"))?;
        let mut tabs = self.model.spaces_mut().iter_mut().flat_map(|s| s.tabs.iter_mut());
        tabs.find(|t| t.id == self.tab).ok_or("missing worker tab")?.cold = false;
        Ok(())
    }
}

pub(super) fn stage(
    original: &Workspace,
    space_id: &str,
    title: &str,
) -> Result<StagedTab, String> {
    let cwd = worker_root(original, space_id)?;
    if title.trim().is_empty() || title.len() > 128 || title.chars().any(char::is_control) {
        return Err("invalid worker name".into());
    }
    let mut model = original.clone();
    let tab = model
        .apply(
            WorkspaceCommand::OpenTab {
                space_id: space_id.to_owned(),
                activate: false,
                tab: OpenTab::Terminal {
                    cwd: Some(cwd.to_owned()),
                    blocks: false,
                    private: false,
                    shell: None,
                },
            },
            now(),
        )
        .map_err(|e| format!("{e:?}"))?
        .ok_or("no worker tab")?;
    model
        .apply(
            WorkspaceCommand::RenameTab {
                tab_id: tab,
                title: title.to_owned(),
            },
            now(),
        )
        .map_err(|e| format!("{e:?}"))?;
    let target = model
        .spaces_mut()
        .iter_mut()
        .find(|s| s.meta.id == space_id)
        .and_then(|s| s.tabs.iter_mut().find(|t| t.id == tab))
        .ok_or("missing worker tab")?;
    let TabKind::Terminal(terminal) = &target.kind else {
        return Err("not a terminal".into());
    };
    let leaf = terminal.active_leaf_id;
    target.cold = false;
    Ok(StagedTab {
        model,
        tab,
        leaf,
        root: cwd.into(),
    })
}

/// Bind the spawned local PTY to the staged tab before the model is published,
/// so renderers never observe the pane as `New` and spawn a duplicate shell.
pub(super) fn bind(staged: &mut StagedTab, space_id: &str, pty: u32) -> Result<Target, String> {
    let mut panes = Vec::new();
    {
        let space = staged
            .model
            .spaces()
            .iter()
            .find(|s| s.meta.id == space_id)
            .ok_or("unknown workspace")?;
        let tab = space
            .tabs
            .iter()
            .find(|t| t.id == staged.tab)
            .ok_or("worker tab is not in the target workspace")?;
        let TabKind::Terminal(terminal) = &tab.kind else {
            return Err("not a terminal".into());
        };
        collect_pane_projections(space_id, staged.tab, &terminal.tree, &mut panes);
    }
    let pane = panes
        .iter()
        .find(|p| p.leaf_id == staged.leaf)
        .ok_or("worker leaf is missing from the staged tab")?;
    if pane.tab_id != staged.tab || pane.pane.space_id.0 != space_id {
        return Err("worker leaf does not belong to the target workspace tab".into());
    }
    if matches!(pane.status, PaneStatus::Disconnected) {
        return Err("worker pane has a partial terminal target".into());
    }
    let target = Target {
        pane: pane.pane.clone(),
        host_id: HostId("local".into()),
        session_id: SessionId(format!("sess-{pty}")),
        pty_instance: terax_state::workspace::PtyInstanceId(format!("local-{pty}")),
        pty_id: pty,
    };
    match write_target(&mut staged.model, &target) {
        TargetWrite::Changed | TargetWrite::Unchanged => Ok(target),
        TargetWrite::Conflict => Err("worker pane is already bound to a different terminal".into()),
        TargetWrite::NotFound => Err("worker leaf is not writable".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn local_workspace() -> (Workspace, String, PathBuf) {
        let mut model = Workspace::new();
        let root = std::env::current_dir().unwrap();
        model
            .apply(
                WorkspaceCommand::CreateSpace {
                    name: "A".into(),
                    root: Some(root.to_string_lossy().into_owned()),
                    env: WorkspaceEnv::default(),
                },
                1.,
            )
            .unwrap();
        let space = model.active_id().unwrap().to_owned();
        (model, space, root)
    }

    #[test]
    fn background_workers_are_distinct_even_with_equal_titles() {
        let (model, space, root) = local_workspace();
        let active = model.spaces()[0].active_tab_id;
        let first = stage(&model, &space, "research").unwrap();
        let second = stage(&first.model, &space, "research").unwrap();
        assert_eq!(model.spaces()[0].tabs.len(), 1);
        assert_eq!(second.model.spaces()[0].tabs.len(), 3);
        assert_eq!(second.model.spaces()[0].active_tab_id, active);
        assert_eq!(second.model.active_id(), Some(space.as_str()));
        assert_eq!(second.root, root);
        assert_ne!(first.tab, second.tab);
        assert_ne!(first.leaf, second.leaf);
        assert!(terminal_leaf(&second.model, first.tab, first.leaf).is_some());
        assert!(terminal_leaf(&second.model, first.tab, second.leaf).is_none());
        assert!(stage(&model, "missing", "test").is_err());
        assert!(stage(&model, &space, "\n").is_err());
    }

    #[test]
    fn the_next_task_gets_a_new_pane_in_the_same_tab() {
        let (model, space, root) = local_workspace();
        let mut first = stage(&model, &space, "worker").unwrap();
        bind(&mut first, &space, 42).unwrap();
        let mut next = again(&first.model, &space, first.tab, first.leaf).unwrap();
        assert_eq!((next.tab, next.leaf, &next.root), (first.tab, first.leaf, &root));
        next.renew().unwrap();
        assert_ne!(next.leaf, first.leaf);
        bind(&mut next, &space, 43).unwrap();
        let tabs = |m: &Workspace| {
            m.spaces()[0].tabs.iter().map(|t| (t.id, t.title.clone())).collect::<Vec<_>>()
        };
        assert_eq!(tabs(&next.model), tabs(&first.model), "no tab comes or goes");
        assert!(terminal_leaf(&next.model, first.tab, first.leaf).is_none());
        let (terminal, _) = terminal_leaf(&next.model, next.tab, next.leaf).unwrap();
        assert_eq!(terminal.active_leaf_id, next.leaf);
        assert!(again(&next.model, &space, first.tab, first.leaf).is_err());
        assert!(again(&first.model, "other", first.tab, first.leaf).is_err());
    }

    #[test]
    fn bind_projects_local_target_and_rebinds_idempotently() {
        let (model, space, _) = local_workspace();
        let mut staged = stage(&model, &space, "worker").unwrap();
        let target = bind(&mut staged, &space, 42).unwrap();
        assert_eq!(bind(&mut staged, &space, 42).unwrap(), target);
        assert!(bind(&mut staged, &space, 43).is_err());
        let tab = staged
            .model
            .spaces()
            .iter()
            .flat_map(|s| &s.tabs)
            .find(|t| t.id == staged.tab)
            .unwrap();
        let TabKind::Terminal(terminal) = &tab.kind else {
            panic!("worker tab is not terminal");
        };
        let mut panes = Vec::new();
        collect_pane_projections(&space, staged.tab, &terminal.tree, &mut panes);
        assert_eq!(panes.len(), 1);
        let proj = &panes[0];
        assert_eq!(proj.leaf_id, staged.leaf);
        assert_eq!(proj.tab_id, staged.tab);
        assert_eq!(proj.pane.space_id, DurableSpaceId(space.clone()));
        assert_eq!(proj.status, PaneStatus::Available);
        assert_eq!(proj.target.as_ref(), Some(&target));
        assert_eq!(target.pane, proj.pane);
        assert_eq!(target.host_id, HostId("local".into()));
        assert_eq!(target.session_id, SessionId("sess-42".into()));
        assert_eq!(
            target.pty_instance,
            terax_state::workspace::PtyInstanceId("local-42".into())
        );
        assert_eq!(target.pty_id, 42);

    }

    #[test]
    fn bind_rejects_missing_space_tab_and_leaf() {
        let (model, space, _) = local_workspace();
        let mut staged = stage(&model, &space, "worker").unwrap();
        assert!(bind(&mut staged, "missing", 7).is_err());
        let leaf = staged.leaf;
        staged.leaf = leaf.wrapping_add(9999);
        assert!(bind(&mut staged, &space, 7).is_err());
        staged.leaf = leaf;
        staged.tab = staged.tab.wrapping_add(9999);
        assert!(bind(&mut staged, &space, 7).is_err());
    }
}
