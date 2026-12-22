//! `workers:<spaceId>`: tells an open panel that its list has changed.
//!
//! The value is only `{ activationEpoch, revision }`. The revision comes from
//! comparing what the panel would list, so no call site has to announce it.
use super::*;

/// Orders publications; the workers lock is never held while publishing.
static PUBLISH: Mutex<()> = Mutex::new(());

pub(super) struct Panel {
    epoch: u64,
    revision: u64,
    listed: String,
}

impl Panel {
    /// Nothing is published until there was something to list.
    fn value(&self) -> Option<Value> {
        (self.revision > 0)
            .then(|| json!({"activationEpoch":self.epoch,"revision":self.revision}))
    }
}

impl Workers {
    /// Everything the panel lists for one Space, as one comparable value.
    fn listed(&self, space: &str) -> Result<String, String> {
        let mut runs: Vec<_> = self
            .live
            .iter()
            .filter(|(_, r)| r.space == space && !r.hidden)
            .map(|(id, r)| {
                let mail = r.inbox.list(id).map_or(0, |m| m.len());
                (id, &r.name, r.revision, r.task_revision, run_status(r), &r.report, mail)
            })
            .collect();
        runs.sort();
        fingerprint((runs, self.coordinators.get(space).map(|c| c.listed())))
    }

    fn note(&mut self, space: &str, epoch: u64) -> Result<(), String> {
        let listed = self.listed(space)?;
        let empty = Workers::default().listed(space)?;
        let panel = self.panels.entry(space.to_owned()).or_insert(Panel {
            epoch,
            revision: 0,
            listed: empty,
        });
        if panel.listed != listed {
            panel.listed = listed;
            panel.revision += 1;
        }
        panel.epoch = epoch;
        Ok(())
    }

    /// Bring every known Space up to date. A Space that is off or gone loses
    /// its entry, so its topic loses its value.
    fn sync_panels(
        &mut self,
        model: &Workspace,
        boot: &str,
        opened: Option<&str>,
        mut refresh: impl FnMut(&mut Self, &HostView<'_>),
    ) -> Vec<(String, Option<Value>)> {
        let mut ids: Vec<String> = self.panels.keys().cloned().collect();
        ids.extend(opened.filter(|id| !self.panels.contains_key(*id)).map(Into::into));
        ids.into_iter()
            .map(|id| {
                let pref = model
                    .spaces()
                    .iter()
                    .find(|s| s.meta.id == id)
                    .and_then(|s| s.meta.orchestration)
                    .filter(|pref| pref.enabled);
                let scope = SpaceScope::new(boot, &id, "host");
                if let (Some(pref), Ok(scope)) = (pref, scope) {
                    let epoch = u64::from(pref.activation_epoch);
                    refresh(
                        self,
                        &HostView {
                            scope: &scope,
                            enabled: true,
                            activation_epoch: epoch,
                            permissions: Permissions::none(),
                            now_ms: clock(),
                        },
                    );
                    let _ = self.note(&id, epoch);
                } else {
                    self.panels.remove(&id);
                }
                let value = self.panels.get(&id).and_then(Panel::value);
                (topic(&id), value)
            })
            .collect()
    }
}

fn topic(space: &str) -> String {
    format!("workers:{space}")
}

/// Publish what changed. `opened` is a Space that somebody just asked about.
pub(super) fn sync(app: &AppHandle, opened: Option<&str>) {
    publish(app, opened, false);
}

/// Returns whether any Space still needs watching. Only the watcher itself
/// may clear `watching`, so there is never a second one.
fn publish(app: &AppHandle, opened: Option<&str>, watcher: bool) -> bool {
    let _order = PUBLISH.lock().unwrap_or_else(|e| e.into_inner());
    let state = app.state::<Mutex<Workers>>();
    let synced = app.state::<WorkspaceService>().with_session(|s| {
        let mut host = state.lock().map_err(|_| "worker registry unavailable")?;
        let model = &s.model;
        let updates = host.sync_panels(model, s.stamp.boot_id.as_str(), opened, |host, view| {
            host.refresh(app, view, model)
        });
        let active = !host.panels.is_empty();
        let start = active && !host.watching;
        if active || watcher {
            host.watching = active;
        }
        Ok((updates, active, start))
    });
    let Ok((updates, active, start)) = synced else {
        return false;
    };
    let stream = app.state::<StateStream>();
    for (topic, value) in updates {
        if stream.replace_topics([(topic.clone(), value)]) {
            stream.touch_remote_topic(&topic);
        }
    }
    if start {
        watch(app.clone());
    }
    active
}

/// Worker exits, tab changes and the off switch happen without a worker
/// request. This sleeps on the existing change signals and ends with the last
/// Space that has orchestration on.
fn watch(app: AppHandle) {
    let mut workspace = app.state::<WorkspaceService>().subscribe_invalidation();
    let mut pty = app.state::<PtyState>().subscribe_invalidation();
    tauri::async_runtime::spawn(async move {
        loop {
            let changed = tokio::select! {
                changed = workspace.changed() => changed,
                changed = pty.changed() => changed,
            };
            let app = app.clone();
            let active = fs::blocking(move || Ok(publish(&app, None, true))).await;
            if changed.is_err() || active != Ok(true) {
                break;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::super::tests::live;
    use super::*;

    fn space(model: &mut Workspace, name: &str) -> String {
        let (name, root) = (name.into(), None);
        let env = WorkspaceEnv::default();
        model.apply(WorkspaceCommand::CreateSpace { name, root, env }, 1.).unwrap();
        model.active_id().unwrap().to_owned()
    }

    fn toggle(model: &mut Workspace, id: &str, enabled: bool) {
        let meta = &model.spaces().iter().find(|s| s.meta.id == id).unwrap().meta;
        let now = meta.orchestration.unwrap_or_default();
        let command = WorkspaceCommand::SetOrchestration {
            space_id: id.into(),
            enabled,
            expected_revision: now.revision,
            activation_epoch: now.activation_epoch,
        };
        model.apply(command, 2.).unwrap();
    }

    fn sync(host: &mut Workers, model: &Workspace, opened: &str) -> Option<Value> {
        let updates = host.sync_panels(model, "boot", Some(opened), |_, _| {});
        updates.into_iter().find(|(t, _)| *t == topic(opened)).unwrap().1
    }

    #[test]
    fn revision_rises_once_per_listed_change_and_carries_nothing_else() {
        let mut model = Workspace::new();
        let a = space(&mut model, "A");
        toggle(&mut model, &a, true);
        let mut host = Workers::default();
        assert_eq!(sync(&mut host, &model, &a), None);

        host.live.insert("run".into(), live(&a));
        let first = sync(&mut host, &model, &a).unwrap();
        assert_eq!(first, json!({"activationEpoch":1,"revision":1}));
        assert_eq!(sync(&mut host, &model, &a), Some(first));

        type Edit = fn(&mut Live);
        let edits: [Edit; 5] = [
            |r| r.set_report("half"),
            |r| r.set_report("done"),
            |r| r.complete = true,
            |r| r.name = "renamed".into(),
            |r| r.hidden = true,
        ];
        for (edit, revision) in edits.into_iter().zip(2..) {
            edit(host.live.get_mut("run").unwrap());
            assert_eq!(sync(&mut host, &model, &a).unwrap()["revision"], revision);
        }
    }

    #[test]
    fn another_space_does_not_move_the_revision_and_off_has_no_value() {
        let mut model = Workspace::new();
        let (a, b) = (space(&mut model, "A"), space(&mut model, "B"));
        toggle(&mut model, &a, true);
        toggle(&mut model, &b, true);
        let mut host = Workers::default();
        host.live.insert("run".into(), live(&a));
        assert_eq!(sync(&mut host, &model, &a).unwrap()["revision"], 1);
        assert_eq!(sync(&mut host, &model, &b), None);

        toggle(&mut model, &a, false);
        assert_eq!(sync(&mut host, &model, &a), None);
        assert!(!host.panels.contains_key(&a) && host.panels.contains_key(&b));
        toggle(&mut model, &a, true);
        // Off and on each start a new epoch.
        assert_eq!(sync(&mut host, &model, &a).unwrap()["activationEpoch"], 3);
    }
}
