use std::collections::HashSet;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tauri::{AppHandle, Manager, Webview};
use terax_state::settings_store::SettingsStore;
use terax_state::workspace::close::{CloseOutcome, ClosePlan, ClosePolicy, CloseTarget};
use terax_state::workspace::pane::PaneAction;
use terax_state::workspace::persistence::{self, BootOptions, WORKSPACE_STORE_NAME};
use terax_state::workspace::{
    BootId, DurableSpaceId, HostId, LifecycleError, OpenTab, PaneKey, PaneProjection, PaneStatus,
    PtyInstanceId, SessionId, Stamp, TabId, TabKind, Target, Workspace, WorkspaceCommand,
    WorkspaceEnv,
};

use crate::modules::{fs, pty::PtyState, state_stream::StateStream, workspace};
use crate::{LaunchInbox, LaunchOwner};

const DEBOUNCE: Duration = Duration::from_secs(3);
const FIRST_RETRY: Duration = Duration::from_secs(1);
const MAX_RETRY: Duration = Duration::from_secs(30);

struct Session {
    model: Workspace,
    path: PathBuf,
    pending_plan: Option<ClosePlan>,
    generation: u64,
    saved: u64,
    deadline: Instant,
    scheduled: bool,
    published_diffs: HashSet<TabId>,
    /// Revision stamp, separate from `generation`/`saved` (autosave
    /// counters). Bumped once per accepted changed transaction; never on
    /// reads, no-ops, rejects, or flush.
    stamp: Stamp,
}

#[derive(Default)]
struct Inner {
    session: Mutex<Option<Session>>,
    last_write: Mutex<Option<Vec<u8>>>,
}

#[derive(Clone, Default)]
pub(crate) struct WorkspaceService(Arc<Inner>);

fn now() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as f64
}

impl Session {
    fn publish(&mut self, stream: &StateStream, ids: &[String]) -> bool {
        let mut view = self.model.view();
        view.stamp = Some(self.stamp.clone());
        let mut panes = Vec::new();
        for space in self.model.spaces().iter() {
            for tab in &space.tabs {
                let TabKind::Terminal(terminal) = &tab.kind else {
                    continue;
                };
                collect_pane_projections(
                    space.meta.id.as_str(),
                    tab.id,
                    &terminal.tree,
                    &mut panes,
                );
            }
        }
        view.panes = panes;
        let mut updates = vec![("workspace".into(), Some(serde_json::json!(view)))];
        updates.extend(ids.iter().map(|id| {
            (
                format!("space:{id}"),
                self.model
                    .space_view(id)
                    .map(|view| serde_json::json!(view)),
            )
        }));

        // Diff text is immutable for the lifetime of its tab ID. Keep its
        // content in a dedicated topic so metadata changes never queue it.
        let mut live_diffs = HashSet::new();
        for tab in self.model.spaces().iter().flat_map(|space| &space.tabs) {
            if let TabKind::AiDiff {
                original_content,
                proposed_content,
                ..
            } = &tab.kind
            {
                live_diffs.insert(tab.id);
                if !self.published_diffs.remove(&tab.id) {
                    updates.push((
                        format!("workspace-diff:{}", tab.id),
                        Some(serde_json::json!({
                            "originalContent": original_content,
                            "proposedContent": proposed_content,
                        })),
                    ));
                }
            }
        }
        for id in self.published_diffs.drain() {
            updates.push((format!("workspace-diff:{id}"), None));
        }
        self.published_diffs = live_diffs;
        stream.replace_topics(updates)
    }
}

/// Canonical bytes of exactly what `publish` would emit (workspace view
/// without stamp, pane projections, every space view, and diff content),
/// so split/resize/cwd-only changes are not missed by the stamp gate.
/// Delta topics are derived from this at publish time; comparing here
/// keeps overflow pre-check before any mutation.
fn view_bytes(model: &Workspace) -> Vec<u8> {
    let mut view = model.view();
    view.stamp = None;
    let mut panes = Vec::new();
    for space in model.spaces().iter() {
        for tab in &space.tabs {
            let TabKind::Terminal(terminal) = &tab.kind else { continue };
            collect_pane_projections(space.meta.id.as_str(), tab.id, &terminal.tree, &mut panes);
        }
    }
    view.panes = panes;
    let mut diffs = Vec::new();
    for tab in model.spaces().iter().flat_map(|s| &s.tabs) {
        if let TabKind::AiDiff { original_content, proposed_content, .. } = &tab.kind {
            diffs.push((tab.id, original_content.as_str(), proposed_content.as_str()));
        }
    }
    let spaces: Vec<_> = model.spaces().iter().map(|s| s.meta.id.as_str()).collect();
    serde_json::to_vec(&(view, spaces.iter().map(|id| model.space_view(id)).collect::<Vec<_>>(), diffs)).unwrap_or_default()
}

/// Sole writer for a leaf's durable `session:{agent,sessionId}` identity
/// (pty_id-keyed). Returns true when the identity changed.
fn set_leaf_session_in(model: &mut Workspace, pty_id: u32, value: Option<terax_state::workspace::AgentSessionRef>) -> bool {
    fn walk(node: &mut terax_state::workspace::PaneNode, pty_id: u32, value: &Option<terax_state::workspace::AgentSessionRef>) -> bool {
        match node {
            terax_state::workspace::PaneNode::Leaf { pty_id: pid, session, .. } if *pid == Some(pty_id) => {
                if session == value { return true }
                *session = value.clone();
                true
            }
            terax_state::workspace::PaneNode::Leaf { .. } => false,
            terax_state::workspace::PaneNode::Split { children, .. } => children.iter_mut().any(|c| walk(c, pty_id, value)),
        }
    }
    model.spaces_mut().iter_mut().flat_map(|s| &mut s.tabs).any(|tab| {
        if let TabKind::Terminal(term) = &mut tab.kind { walk(&mut term.tree, pty_id, &value) } else { false }
    })
}

/// Read a leaf's durable session id by pty_id (None when unwritten).
fn leaf_ref_in(
    model: &Workspace,
    pty_id: u32,
) -> Option<terax_state::workspace::AgentSessionRef> {
    fn walk(
        node: &terax_state::workspace::PaneNode,
        pty_id: u32,
    ) -> Option<terax_state::workspace::AgentSessionRef> {
        match node {
            terax_state::workspace::PaneNode::Leaf {
                pty_id: pid,
                session,
                ..
            } => (*pid == Some(pty_id)).then(|| session.clone()).flatten(),
            terax_state::workspace::PaneNode::Split { children, .. } => {
                children.iter().find_map(|c| walk(c, pty_id))
            }
        }
    }
    model.spaces().iter().flat_map(|s| &s.tabs).find_map(|tab| match &tab.kind {
        TabKind::Terminal(term) => walk(&term.tree, pty_id),
        _ => None,
    })
}

fn leaf_session_id_in(model: &Workspace, pty_id: u32) -> Option<String> {
    fn walk(node: &terax_state::workspace::PaneNode, pty_id: u32) -> Option<String> {
        match node {
            terax_state::workspace::PaneNode::Leaf { pty_id: pid, session, .. } => (*pid == Some(pty_id)).then(|| session.as_ref().map(|s| s.session_id.clone())).flatten(),
            terax_state::workspace::PaneNode::Split { children, .. } => children.iter().find_map(|c| walk(c, pty_id)),
        }
    }
    model.spaces().iter().flat_map(|s| &s.tabs).find_map(|tab| match &tab.kind {
        TabKind::Terminal(term) => walk(&term.tree, pty_id),
        _ => None,
    })
}

impl Session {
    fn commit_publish(
        &mut self,
        stream: &StateStream,
        ids: &[String],
        before: &[u8],
    ) -> Result<bool, String> {
        let changed = view_bytes(&self.model) != before;
        if !changed {
            return Ok(false);
        }
        // overflow check before mutation of stamp: bumped() errors on max
        let _next = self
            .stamp
            .bumped()
            .map_err(|e| LifecycleError::invalid(e.message).to_string())?;
        bump_stamp(self)?;
        self.publish(stream, ids);
        Ok(true)
    }
}

fn write_workspace(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or("missing workspace directory")?;
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    fs::file::write_atomic(path, bytes).map_err(|e| e.to_string())?;
    #[cfg(target_os = "linux")]
    {
        // The store's app-data directory may itself have just been created.
        // Sync both entries on every write so failed syncs remain retryable.
        sync_directory(parent).map_err(|e| e.to_string())?;
        if let Some(ancestor) = parent.parent() {
            sync_directory(ancestor).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn sync_directory(path: &Path) -> std::io::Result<()> {
    std::fs::File::open(path)?.sync_all()
}

impl WorkspaceService {
    fn with_session<T>(
        &self,
        action: impl FnOnce(&mut Session) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut slot = self.0.session.lock().unwrap();
        action(slot.as_mut().ok_or("workspace has not booted")?)
    }

    /// Persisted layout change: schedule a flush and invalidate stale
    /// projections (single bump for this transaction). `no_bump` marks
    /// autosave bookkeeping without a model change.
    fn changed(&self, session: &mut Session) {
        session.generation += 1;
        session.deadline = Instant::now() + DEBOUNCE;
        if session.scheduled {
            return;
        }
        session.scheduled = true;
        let service = self.clone();
        tauri::async_runtime::spawn(async move {
            let mut retry = FIRST_RETRY;
            loop {
                let session_service = service.clone();
                let delay = fs::blocking(move || {
                    session_service.with_session(|session| {
                        if session.saved == session.generation {
                            session.scheduled = false;
                            return Ok(None);
                        }
                        Ok(Some(
                            session.deadline.saturating_duration_since(Instant::now()),
                        ))
                    })
                })
                .await;
                match delay {
                    Ok(None) => return,
                    Ok(Some(delay)) if delay.is_zero() => {
                        let writer = service.clone();
                        match fs::blocking(move || writer.flush()).await {
                            Ok(()) => retry = FIRST_RETRY,
                            Err(e) => {
                                log::error!("Could not save workspace: {e}");
                                tokio::time::sleep(retry).await;
                                retry = (retry * 2).min(MAX_RETRY);
                            }
                        }
                    }
                    Ok(Some(delay)) => tokio::time::sleep(delay).await,
                    Err(e) => {
                        log::error!("Could not check workspace autosave: {e}");
                        tokio::time::sleep(retry).await;
                        retry = (retry * 2).min(MAX_RETRY);
                    }
                }
            }
        });
    }

    pub(crate) fn flush(&self) -> Result<(), String> {
        let mut last_write = self.0.last_write.lock().unwrap();
        let (path, generation, bytes, active_tabs) = {
            let slot = self.0.session.lock().unwrap();
            let Some(session) = slot.as_ref() else {
                return Ok(());
            };
            if session.saved == session.generation {
                return Ok(());
            }
            (
                session.path.clone(),
                session.generation,
                persistence::save_workspace(&session.model).map_err(|e| e.to_string())?,
                persistence::active_tab_ids(&session.model),
            )
        };
        if last_write.as_ref() != Some(&bytes) {
            write_workspace(&path, &bytes)?;
            *last_write = Some(bytes);
        }
        self.with_session(|session| {
            session.saved = generation;
            persistence::record_saved_active_tab_ids(&mut session.model, active_tabs);
            Ok(())
        })
    }
}

fn terminal_leaf(
    model: &Workspace,
    tab: TabId,
    leaf: u32,
) -> Option<(
    &terax_state::workspace::TerminalTab,
    &terax_state::workspace::SpaceMeta,
)> {
    let space = model.space_for_tab(tab)?;
    let tab = space.tabs.iter().find(|candidate| candidate.id == tab)?;
    match &tab.kind {
        TabKind::Terminal(terminal) if terminal.tree.has_leaf(leaf) => {
            Some((terminal, &space.meta))
        }
        _ => None,
    }
}

pub(crate) fn with_terminal_leaf<T>(
    app: &AppHandle,
    tab: TabId,
    leaf: u32,
    action: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    app.state::<WorkspaceService>().with_session(|session| {
        terminal_leaf(&session.model, tab, leaf)
            .ok_or("workspace terminal is no longer available")?;
        action()
    })
}

#[derive(Clone, serde::Serialize)]
pub(crate) struct ControlContext {
    window_id: &'static str,
    space_id: String,
    tab_id: Option<TabId>,
    pane_id: Option<u32>,
    source: &'static str,
}

fn resolve_control_context(model: &Workspace, caller: Option<u32>) -> Option<ControlContext> {
    if let Some(leaf) = caller {
        for space in model.spaces() {
            if let Some(tab) = space.tabs.iter().find(|tab| {
                matches!(&tab.kind, TabKind::Terminal(terminal) if terminal.tree.has_leaf(leaf))
            }) {
                return Some(ControlContext {
                    window_id: "main",
                    space_id: space.meta.id.clone(),
                    tab_id: Some(tab.id),
                    pane_id: Some(leaf),
                    source: "caller",
                });
            }
        }
    }

    let id = model.active_id()?;
    let space = model.spaces().iter().find(|space| space.meta.id == id)?;
    let tab = space
        .tabs
        .iter()
        .find(|tab| Some(tab.id) == space.active_tab_id);
    Some(ControlContext {
        window_id: "main",
        space_id: id.to_owned(),
        tab_id: tab.map(|tab| tab.id),
        pane_id: tab.and_then(|tab| match &tab.kind {
            TabKind::Terminal(terminal) => Some(terminal.active_leaf_id),
            _ => None,
        }),
        source: "active",
    })
}

pub(crate) fn control_context(
    app: &AppHandle,
    caller: Option<u32>,
) -> Result<ControlContext, String> {
    app.state::<WorkspaceService>().with_session(|session| {
        resolve_control_context(&session.model, caller)
            .ok_or_else(|| "workspace has no active space".to_owned())
    })
}

fn close_policy(app: &AppHandle) -> ClosePolicy {
    app.state::<SettingsStore>()
        .read_settings(|settings| ClosePolicy {
            confirm_running_terminal: settings.confirm_close_running_terminal,
        })
}

fn main_app(webview: &Webview) -> Result<AppHandle, String> {
    if webview.label() != "main" {
        return Err("workspace actions belong to the main window".into());
    }
    Ok(webview.app_handle().clone())
}

fn open_files(model: &mut Workspace, files: &[String]) -> Result<(), String> {
    let space_id = model
        .active_id()
        .ok_or("workspace has no active space")?
        .to_string();
    for path in files {
        model
            .apply(
                WorkspaceCommand::OpenTab {
                    space_id: space_id.clone(),
                    activate: true,
                    tab: OpenTab::launch_file(path.clone()),
                },
                now(),
            )
            .map_err(|e| format!("{e:?}"))?;
    }
    Ok(())
}

fn boot(app: &AppHandle) -> Result<(), String> {
    let service = app.state::<WorkspaceService>();
    let mut slot = service.0.session.lock().unwrap();
    if slot.is_some() {
        return Ok(());
    }
    let path = tauri_plugin_store::resolve_store_path(app, WORKSPACE_STORE_NAME)
        .map_err(|e| e.to_string())?;
    let mut model = match std::fs::read(&path) {
        Ok(bytes) if !bytes.is_empty() => {
            let model = persistence::load_workspace(&bytes).map_err(|e| e.to_string())?;
            if persistence::needs_migration_bytes(&bytes) {
                // First conversion: exclusive verified backup of the
                // original bytes before any converted write can happen.
                persistence::ensure_backup(&path, &bytes).map_err(|e| e.to_string())?;
            }
            model
        }
        Ok(_) => return Err("workspace store is empty; preserving the file".into()),
        Err(e) if e.kind() == ErrorKind::NotFound => Workspace::default(),
        Err(e) => return Err(e.to_string()),
    };
    let default_env = app.state::<SettingsStore>().read_settings(|settings| {
        settings
            .default_workspace_env
            .strip_prefix("wsl:")
            .filter(|distro| !distro.is_empty())
            .map(|distro| WorkspaceEnv::Wsl {
                distro: distro.to_owned(),
            })
            .unwrap_or_default()
    });
    let env = model
        .spaces()
        .iter()
        .find(|s| Some(s.meta.id.as_str()) == model.active_id())
        .map_or(&default_env, |s| &s.meta.env);
    let home = dirs::home_dir().as_deref().map(fs::to_canon);
    let restored_home = match env {
        WorkspaceEnv::Local => home.clone(),
        WorkspaceEnv::Wsl { distro } => workspace::wsl_home(distro.clone()).ok(),
        WorkspaceEnv::Ssh { .. } => None,
    };
    let registry = app.state::<workspace::WorkspaceRegistry>();
    if let Some(restored_home) = &restored_home {
        let _ = registry.authorize(workspace::resolve_path(restored_home, &workspace::core_env(env)));
    }
    let launch_dir = Some(fs::to_canon(workspace::resolve_launch_dir()));
    {
        let inbox = app.state::<Mutex<LaunchInbox>>();
        let mut inbox = inbox.lock().unwrap();
        persistence::boot_workspace(
            &mut model,
            BootOptions {
                explicit_launch_dir: inbox.pending.dir.clone(),
                launch_dir,
                home,
                restored_home,
                default_env,
                now: now(),
            },
        )
        .map_err(|e| format!("{e:?}"))?;
        open_files(&mut model, &inbox.pending.files)?;
        inbox.owner = LaunchOwner::Native;
        inbox.pending = Default::default();
    }
    for (env, cwd) in persistence::restored_cwds(&model) {
        let _ = registry.authorize(workspace::resolve_path(&cwd, &workspace::core_env(&env)));
    }
    let ids = model
        .spaces()
        .iter()
        .map(|s| s.meta.id.clone())
        .collect::<Vec<_>>();
    let session = slot.insert(Session {
        model,
        path,
        generation: 0,
        saved: 0,
        pending_plan: None,
        deadline: Instant::now(),
        scheduled: false,
        published_diffs: HashSet::new(),
        stamp: Stamp::new(new_boot_id()),
    });
    session.publish(&app.state::<StateStream>(), &ids);
    service.changed(session);
    Ok(())
}

#[cfg(target_os = "macos")]
pub(crate) fn open_pending(app: &AppHandle) -> Result<(), String> {
    let service = app.state::<WorkspaceService>();
    service.with_session(|s| {
        let state = app.state::<Mutex<LaunchInbox>>();
        let mut inbox = state.lock().unwrap();
        if inbox.pending.files.is_empty() {
            return Ok(());
        }
        open_files(&mut s.model, &inbox.pending.files)?;
        inbox.pending = Default::default();
        let id = s
            .model
            .active_id()
            .expect("boot selected a space")
            .to_string();
        let before = view_bytes(&s.model);
        if s.commit_publish(&app.state::<StateStream>(), &[id], &before)? {
            service.changed(s);
        }
        Ok(())
    })
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn workspace_boot(webview: Webview) -> Result<(), String> {
    let app = main_app(&webview)?;
    fs::blocking(move || boot(&app)).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn workspace_command(
    webview: Webview,
    command: WorkspaceCommand,
    base: Stamp,
) -> Result<Option<TabId>, String> {
    let app = main_app(&webview)?;
    fs::blocking(move || {
        let service = app.state::<WorkspaceService>();
        service.with_session(|s| {
            check_base(&s.stamp, &base)?;
            let mut affected = s.model.affected_spaces(&command);
            let create = matches!(command, WorkspaceCommand::CreateSpace { .. });
            let before = view_bytes(&s.model);
            let result = s
                .model
                .apply(command, now())
                .map_err(|e| format!("{e:?}"))?;
            if create {
                affected.extend(s.model.active_id().map(str::to_owned));
            }
            if s.commit_publish(&app.state::<StateStream>(), &affected, &before)? {
                service.changed(s);
            }
            Ok(result)
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn workspace_switch_environment(
    webview: Webview,
    space_id: String,
    env: WorkspaceEnv,
    base: Stamp,
) -> Result<Vec<u32>, String> {
    let app = main_app(&webview)?;
    fs::blocking(move || {
        let service = app.state::<WorkspaceService>();
        let changing = service.with_session(|s| {
            check_base(&s.stamp, &base)?;
            s.model
                .environment_change_needed(&space_id, &env)
                .map_err(|e| format!("{e:?}"))
        })?;
        if !changing {
            return Ok(Vec::new());
        }
        let home = match &env {
            WorkspaceEnv::Local => dirs::home_dir()
                .as_deref()
                .map(fs::to_canon)
                .ok_or("could not resolve home directory")?,
            WorkspaceEnv::Wsl { distro } => workspace::wsl_home(distro.clone())?,
            WorkspaceEnv::Ssh { .. } => return Err("SSH workspaces resolve their home on the remote host".into()),
        };
        service.with_session(|s| {
            check_base(&s.stamp, &base)?;
            let before = view_bytes(&s.model);
            let disposed = s
                .model
                .switch_environment(&space_id, env.clone(), home.clone(), now())
                .map_err(|e| format!("{e:?}"))?;
            let _ = app
                .state::<workspace::WorkspaceRegistry>()
                .authorize(workspace::resolve_path(&home, &workspace::core_env(&env)));
            let ids = s
                .model
                .spaces()
                .iter()
                .map(|space| space.meta.id.clone())
                .collect::<Vec<_>>();
            if s.commit_publish(&app.state::<StateStream>(), &ids, &before)? {
                service.changed(s);
            }
            Ok(disposed)
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn workspace_pane(
    webview: Webview,
    tab_id: TabId,
    action: PaneAction,
    base: Stamp,
) -> Result<Option<u32>, String> {
    let app = main_app(&webview)?;
    fs::blocking(move || {
        let service = app.state::<WorkspaceService>();
        service.with_session(|s| {
            check_base(&s.stamp, &base)?;
            if let PaneAction::SetCwd { leaf_id, cwd } = &action {
                if s.model.pane_cwd_matches(tab_id, *leaf_id, cwd) {
                    return Ok(None);
                }
            }
            let space = s
                .model
                .space_for_tab(tab_id)
                .ok_or("UnknownTab")?
                .meta
                .id
                .clone();
            let before = view_bytes(&s.model);
            let result = s
                .model
                .apply_pane(tab_id, action)
                .map_err(|e| format!("{e:?}"))?;
            if s.commit_publish(&app.state::<StateStream>(), &[space], &before)? {
                service.changed(s);
            }
            Ok(result)
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn workspace_close_plan(
    webview: Webview,
    target: CloseTarget,
) -> Result<ClosePlan, String> {
    let app = main_app(&webview)?;
    fs::blocking(move || {
        let policy = close_policy(&app);
        let ptys = app.state::<PtyState>();
        app.state::<WorkspaceService>().with_session(|s| {
            let mut plan = s
                .model
                .close_plan(target, policy, |leaf| ptys.pane_has_process("main", leaf))
                .map_err(|e| format!("{e:?}"))?;
            plan.base = Some(s.stamp.clone());
            s.pending_plan = Some(plan.clone());
            Ok(plan)
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn workspace_close(
    webview: Webview,
    confirmed: ClosePlan,
) -> Result<CloseOutcome, String> {
    let app = main_app(&webview)?;
    fs::blocking(move || {
        let policy = close_policy(&app);
        let ptys = app.state::<PtyState>();
        let service = app.state::<WorkspaceService>();
        service.with_session(|s| {
            if s.pending_plan.as_ref() != Some(&confirmed) {
                return Err("StaleClosePlan".into());
            }
            if let Some(plan_base) = &confirmed.base {
                check_base(&s.stamp, plan_base)?;
            }
            s.pending_plan = None;
            let before = view_bytes(&s.model);
            let result = s
                .model
                .apply_close(confirmed, policy, |leaf| {
                    ptys.pane_has_process("main", leaf)
                })
                .map_err(|e| format!("{e:?}"))?;
            if !result.close_window
                && s.commit_publish(
                    &app.state::<StateStream>(),
                    &result.affected_space_ids,
                    &before,
                )?
            {
                service.changed(s);
            }
            Ok(result)
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn workspace_flush(webview: Webview) -> Result<(), String> {
    let app = main_app(&webview)?;
    fs::blocking(move || app.state::<WorkspaceService>().flush()).await
}

fn new_boot_id() -> BootId {
    // No uuid dependency in the app crate: process-unique boot stamp.
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    BootId(format!("boot-{}-{nanos}", std::process::id()))
}

fn check_base(stamp: &Stamp, base: &Stamp) -> Result<(), String> {
    if stamp == base {
        return Ok(());
    }
    let current = serde_json::to_string(stamp).unwrap_or_default();
    Err(format!(
        "RevisionConflict: stale base; current stamp is {current}"
    ))
}

fn bump_stamp(session: &mut Session) -> Result<(), String> {
    session.stamp = session
        .stamp
        .bumped()
        .map_err(|e| LifecycleError::invalid(e.message).to_string())?;
    Ok(())
}

impl WorkspaceService {
    /// Project every durable pane to its current target status. `new`
    /// permits spawn; a partially-hinted legacy leaf is `disconnected`
    /// until a live backend verifies it via `record_target`.
    pub(crate) fn pane_snapshot(&self) -> Result<(Stamp, Vec<PaneProjection>), LifecycleError> {
        self.with_session(|session| {
            session
                .model
                .ensure_pane_ids()
                .map_err(|e| format!("{e:?}"))?;
            let mut projections = Vec::new();
            for space in session.model.spaces() {
                for tab in &space.tabs {
                    let TabKind::Terminal(terminal) = &tab.kind else {
                        continue;
                    };
                    collect_pane_projections(
                        space.meta.id.as_str(),
                        tab.id,
                        &terminal.tree,
                        &mut projections,
                    );
                }
            }
            Ok((session.stamp.clone(), projections))
        })
        .map_err(LifecycleError::invalid)
    }

    /// Record the live target for a pane after spawn/attach. Rejects
    /// replacing a different live target; no host IO happens under the
    /// workspace lock. Returns the new stamp (bumped once on change).
    pub(crate) fn record_target(
        &self,
        app: &AppHandle,
        base: Stamp,
        target: Target,
    ) -> Result<Stamp, LifecycleError> {
        let space_id = target.pane.space_id.0.clone();
        let out = self.with_session(|session| {
            check_base(&session.stamp, &base)?;
            match write_target(&mut session.model, &target) {
                TargetWrite::Changed => {
                    let _next = session.stamp.bumped().map_err(|e| LifecycleError::invalid(e.message).to_string())?;
                    bump_stamp(session)?;
                    // Publish before returning so projections never lag the
                    // mutation, then schedule persistence via changed().
                    session.publish(&app.state::<StateStream>(), &[space_id.clone()]);
                    self.changed(session);
                    Ok(session.stamp.clone())
                }
                TargetWrite::Unchanged => Ok(session.stamp.clone()),
                TargetWrite::NotFound => Err(format!(
                    "unknown pane {} in space {}",
                    target.pane.pane_id.0, target.pane.space_id.0
                )),
                TargetWrite::Conflict => {
                    let err = LifecycleError::stale(format!(
                        "pane {} already has a different live target",
                        target.pane.pane_id.0
                    ));
                    Err(err.to_string())
                }
            }
        });
        out.map_err(|e| {
            if e.starts_with("RevisionConflict") {
                LifecycleError::conflict(parse_stamp(&e).unwrap_or_else(|| base.clone()))
            } else {
                LifecycleError::invalid(e)
            }
        })
    }
}

impl WorkspaceService {
    /// Sole writer for durable leaf session identity; publishes and
    /// schedules persistence only when the identity actually changes.
    pub(crate) fn set_leaf_session(&self, app: &AppHandle, pty_id: u32, value: Option<terax_state::workspace::AgentSessionRef>) -> bool {
        let service = self.clone();
        let mut changed_flag = false;
        let _ = self.with_session(|session| {
            let before = view_bytes(&session.model);
            let touched = set_leaf_session_in(&mut session.model, pty_id, value.clone());
            if !touched { return Ok(()); }
            // Determine affected space for topic; publish all spaces' topics via space ids list
            changed_flag = true;
            let ids: Vec<String> = session.model.spaces().iter().map(|s| s.meta.id.clone()).collect();
            if session.commit_publish(&app.state::<StateStream>(), &ids, &before).unwrap_or(false) {
                service.changed(session);
            }
            Ok(())
        });
        changed_flag
    }

    pub(crate) fn current_leaf_session(&self, pty_id: u32) -> Option<String> {
        self.with_session(|s| Ok(leaf_session_id_in(&s.model, pty_id))).ok().flatten()
    }

    /// The stored agent-session ref for the leaf currently bound to
    /// `pty_id`, if any. Used by the one-time resume on fresh spawn.
    pub(crate) fn leaf_session_ref(
        &self,
        pty_id: u32,
    ) -> Option<terax_state::workspace::AgentSessionRef> {
        self.with_session(|session| Ok(leaf_ref_in(&session.model, pty_id)))
            .ok()
            .flatten()
    }

    pub(crate) fn leaf_session_space_id(&self, pty_id: u32) -> Option<String> {
        self.with_session(|s| {
            for space in s.model.spaces() {
                if leaf_session_id_in_space(space, pty_id).is_some() { return Ok(Some(space.meta.id.clone())); }
            }
            Ok(None)
        }).ok().flatten()
    }
}

fn leaf_session_id_in_space(space: &terax_state::workspace::Space, pty_id: u32) -> Option<()> {
    fn walk(node: &terax_state::workspace::PaneNode, pty_id: u32) -> bool {
        match node {
            terax_state::workspace::PaneNode::Leaf { pty_id: pid, .. } => *pid == Some(pty_id),
            terax_state::workspace::PaneNode::Split { children, .. } => children.iter().any(|c| walk(c, pty_id)),
        }
    }
    space.tabs.iter().any(|tab| matches!(&tab.kind, TabKind::Terminal(term) if walk(&term.tree, pty_id))).then_some(())
}

static SESSION_ENDING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Quit seam: true while the app is exiting. Set from `RunEvent::Exit`
/// before flushing; `agent_state` retains resumable leaf identities
/// while this is set.
pub(crate) fn session_ending() -> bool {
    SESSION_ENDING.load(std::sync::atomic::Ordering::SeqCst)
}

pub(crate) fn mark_session_ending() {
    SESSION_ENDING.store(true, std::sync::atomic::Ordering::SeqCst);
}

fn parse_stamp(error: &str) -> Option<Stamp> {
    let start = error.find('{')?;
    serde_json::from_str(&error[start..]).ok()
}

fn collect_pane_projections(
    space_id: &str,
    tab_id: TabId,
    node: &terax_state::workspace::PaneNode,
    out: &mut Vec<PaneProjection>,
) {
    match node {
        terax_state::workspace::PaneNode::Leaf {
            id,
            pane_id,
            host_id,
            session_id,
            pty_instance,
            pty_id,
            ..
        } => {
            let Some(pane_id) = pane_id else { return };
            let pane = PaneKey {
                space_id: DurableSpaceId(space_id.to_owned()),
                pane_id: pane_id.clone(),
            };
            let target = match (host_id, session_id, pty_instance, pty_id) {
                (Some(h), Some(s), Some(p), Some(id)) => Some(Target {
                    pane: pane.clone(),
                    host_id: h.clone(),
                    session_id: s.clone(),
                    pty_instance: p.clone(),
                    pty_id: *id,
                }),
                _ => None,
            };
            let status = if target.is_some() {
                PaneStatus::Available
            } else if host_id.is_some()
                || session_id.is_some()
                || pty_instance.is_some()
                || pty_id.is_some()
            {
                PaneStatus::Disconnected
            } else {
                PaneStatus::New
            };
            out.push(PaneProjection {
                pane,
                tab_id,
                leaf_id: *id,
                target,
                status,
            });
        }
        terax_state::workspace::PaneNode::Split { children, .. } => {
            for child in children {
                collect_pane_projections(space_id, tab_id, child, out);
            }
        }
    }
}

enum TargetWrite {
    Changed,
    Unchanged,
    NotFound,
    Conflict,
}

fn write_target(model: &mut Workspace, target: &Target) -> TargetWrite {
    for space in model.spaces_mut() {
        if space.meta.id != target.pane.space_id.0 {
            continue;
        }
        for tab in &mut space.tabs {
            let TabKind::Terminal(terminal) = &mut tab.kind else {
                continue;
            };
            match write_target_into(&mut terminal.tree, target) {
                TargetWrite::NotFound => continue,
                other => return other,
            }
        }
        return TargetWrite::NotFound;
    }
    TargetWrite::NotFound
}

fn write_target_into(node: &mut terax_state::workspace::PaneNode, target: &Target) -> TargetWrite {
    match node {
        terax_state::workspace::PaneNode::Leaf {
            pane_id,
            host_id,
            session_id,
            pty_instance,
            pty_id,
            ..
        } => {
            if pane_id.as_ref() != Some(&target.pane.pane_id) {
                return TargetWrite::NotFound;
            }
            let existing = match (&*host_id, &*session_id, &*pty_instance, &*pty_id) {
                (Some(h), Some(s), Some(p), Some(id)) => Some(Target {
                    pane: target.pane.clone(),
                    host_id: h.clone(),
                    session_id: s.clone(),
                    pty_instance: p.clone(),
                    pty_id: *id,
                }),
                _ => None,
            };
            if let Some(existing) = &existing {
                if existing == target {
                    return TargetWrite::Unchanged;
                }
                return TargetWrite::Conflict;
            }
            *host_id = Some(target.host_id.clone());
            *session_id = Some(target.session_id.clone());
            *pty_instance = Some(target.pty_instance.clone());
            *pty_id = Some(target.pty_id);
            TargetWrite::Changed
        }
        terax_state::workspace::PaneNode::Split { children, .. } => {
            for child in children {
                match write_target_into(child, target) {
                    TargetWrite::NotFound => continue,
                    other => return other,
                }
            }
            TargetWrite::NotFound
        }
    }
}
#[cfg(test)]
#[path = "tests/service.rs"]
mod tests;

pub(crate) mod assistant;
