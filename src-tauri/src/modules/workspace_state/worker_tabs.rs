//! Prepare a background tab without exposing it to a renderer before PTY admission.
use super::*;

pub(super) struct StagedTab {
    pub model: Workspace,
    pub tab: TabId,
    pub leaf: u32,
    pub root: PathBuf,
}

pub(super) fn stage(
    original: &Workspace,
    space_id: &str,
    title: &str,
) -> Result<StagedTab, String> {
    let meta = &original
        .spaces()
        .iter()
        .find(|s| s.meta.id == space_id)
        .ok_or("unknown workspace")?
        .meta;
    if !meta.env.is_local() || original.is_remote_preserved(space_id) {
        return Err("worker requires a local workspace".into());
    }
    let cwd = meta
        .root
        .as_deref()
        .filter(|p| Path::new(p).is_absolute())
        .ok_or("worker requires an absolute workspace root")?;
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn background_workers_are_distinct_even_with_equal_titles() {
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
}
