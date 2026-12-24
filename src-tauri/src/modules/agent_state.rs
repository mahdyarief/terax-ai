use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use specta::Type;
use tauri::{AppHandle, Manager, Webview};
use terax_control_protocol::hook::AgentEvent;
use terax_state::Change;
use terax_state::agents::policy::{
    display_agent, AgentSource, NotificationEffect, NotificationFocus, NotificationSettings,
};
use terax_state::agents::reducer::{ModelEvent, SignalKind};
use terax_state::agents::{Update, WindowAgents};
use terax_state::settings_store::SettingsStore;

use super::{agent_notification, agent_resume, state_stream::StateStream};

const ENTITIES: &str = "agents";
const SUMMARY: &str = "agents:summary";

#[derive(Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AgentFocus {
    window_focused: bool,
    visible_leaves: BTreeSet<u32>,
    focused_leaf: Option<u32>,
}

impl AgentFocus {
    fn notification(&self, source: AgentSource, leaf: u32) -> NotificationFocus {
        NotificationFocus {
            focused: self.window_focused,
            visible: match source {
                AgentSource::Terminal => self.visible_leaves.contains(&leaf),
            },
        }
    }
}

#[derive(Default)]
struct Owner {
    agents: WindowAgents,
    // The legacy UI owns delivery until the migrated shell starts reporting focus.
    focus: Option<AgentFocus>,
}

#[derive(Default)]
struct Registry {
    windows: BTreeMap<String, Owner>,
    expiry_running: bool,
}

#[derive(Default)]
pub struct AgentService(Mutex<Registry>);

pub(super) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

// The tab badge expires after elapsed time, independently of wall-clock corrections.
fn elapsed_ms() -> u64 {
    static START: OnceLock<Instant> = OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_millis() as u64
}

impl AgentService {
    /// Only project status for PTYs already verified by the scoped snapshot.
    /// A Space's own window holds its agents, else "main", also while a browser shows it.
    pub(super) fn project_tabs<'a>(
        &self,
        tabs: impl Iterator<Item = &'a mut super::web_remote::tabs::RemoteTabEntry>,
    ) {
        use terax_state::agents::Activity;
        let registry = self.lock();
        for entry in tabs {
            let tab = &mut entry.tab;
            let Some((owner, owned)) = registry.windows.values().find_map(|owner| {
                let owned: Vec<_> = tab.panes.iter().filter_map(|pane| {
                    pane.pty_id
                        .filter(|&id| owner.agents.owns_pane(id, pane.leaf_id, tab.id))
                        .map(|id| (id, pane.leaf_id))
                }).collect();
                (!owned.is_empty()).then_some((owner, owned))
            }) else {
                continue;
            };
            let ids: Vec<_> = owned.iter().map(|(id, _)| *id).collect();
            tab.agent = owner.agents.tab_activity(&ids).map(|(activity, name)| {
                let pane = owned.iter()
                    .find(|(id, _)| {
                        owner.agents.tab_activity(&[*id]).is_some_and(|single| {
                            single.0 == activity && single.1 == name
                        })
                    })
                    .map(|(_, leaf)| *leaf);
                let quiet_since = name
                    .filter(|_| activity == Activity::Idle)
                    .and_then(|name| owner.agents.quiet(&ids, name));
                super::web_remote::tabs::RemoteAgent {
                    quiet_since,
                    silent: name.is_some_and(|name| owner.agents.silent(&ids, name)),
                    kind: name.map(str::to_owned),
                    state: match activity {
                        Activity::Idle if quiet_since.is_some() => "quiet",
                        Activity::Idle => "idle",
                        Activity::Finished => "finished",
                        Activity::Working => "working",
                        Activity::Attention => "attention",
                    }.into(),
                    pane,
                }
            });
        }
    }

    /// Adds to each listed terminal the agent in it, what is known about that
    /// agent, and when the terminal last printed. Never what it printed.
    pub(super) fn describe_terminals(
        &self,
        rows: &mut serde_json::Value,
        last_output: impl Fn(u32) -> Option<u64>,
    ) {
        let number = |value: &serde_json::Value| u32::try_from(value.as_u64()?).ok();
        let registry = self.lock();
        for row in rows.as_array_mut().into_iter().flatten() {
            let (Some(tab), Some(leaf)) = (number(&row["tabId"]), number(&row["paneId"])) else {
                continue;
            };
            let Some((agents, pty)) = registry
                .windows
                .values()
                .find_map(|owner| Some((&owner.agents, owner.agents.pty_in(leaf, tab)?)))
            else {
                continue;
            };
            if let Some((name, state)) = agents.describe(pty) {
                row["agent"] = serde_json::json!({ "name": name, "state": state });
            }
            if let Some(at) = last_output(pty) {
                row["lastOutputAt"] = at.into();
            }
        }
    }

    fn lock(&self) -> MutexGuard<'_, Registry> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

pub fn initialize(stream: &StateStream) {
    stream.publish_batch([
        (ENTITIES, Change::Entities(Default::default())),
        (
            SUMMARY,
            Change::Replace(serde_json::json!(WindowAgents::default().summary())),
        ),
    ]);
}

fn publish(stream: &StateStream, label: &str, model: &WindowAgents, update: Update) {
    let changed = !update.entities.upsert.is_empty() || !update.entities.remove.is_empty();
    let entities = changed.then_some((ENTITIES, Change::Entities(update.entities)));
    let summary = update
        .summary_changed
        .then(|| (SUMMARY, Change::Replace(serde_json::json!(model.summary()))));
    if entities.is_some() || summary.is_some() {
        stream.publish_for(label, entities.into_iter().chain(summary));
        if changed {
            stream.touch_remote_topic(ENTITIES);
        }
    }
}

impl Owner {
    fn commit(
        &mut self,
        stream: &StateStream,
        label: &str,
        mut update: Update,
        now: u64,
        settings: impl FnOnce() -> NotificationSettings,
    ) -> Option<NotificationEffect> {
        let effect = update.notification.take().and_then(|intent| {
            let focus = self
                .focus
                .as_ref()?
                .notification(intent.target.source, intent.target.leaf_id);
            self.agents
                .notifications
                .route(intent, focus, settings(), now)
        });
        update.summary_changed |= effect.is_some();
        publish(stream, label, &self.agents, update);
        effect
    }

}

/// A notice about a custom agent carries the owner's label, not its id.
fn name_custom(app: &AppHandle, update: &mut Update) {
    let Some(intent) = &mut update.notification else { return };
    app.state::<SettingsStore>().read_settings(|settings| {
        if let Some(label) = settings.custom_label(&intent.target.agent) {
            intent.title = intent.title.replacen(&display_agent(&intent.target.agent), label, 1);
        }
    });
}

pub fn update_window<T>(
    app: &AppHandle,
    label: &str,
    action: impl FnOnce(&mut WindowAgents) -> (Update, T),
) -> T {
    let service = app.state::<AgentService>();
    let mut registry = service.lock();
    let owner = registry.windows.entry(label.to_owned()).or_default();
    let (mut update, result) = action(&mut owner.agents);
    name_custom(app, &mut update);
    let effect = owner.commit(&app.state::<StateStream>(), label, update, now_ms(), || {
        agent_notification::settings(app)
    });
    drop(registry);
    if let Some(effect) = effect {
        agent_notification::deliver(app, label, effect);
    }
    result
}

pub(super) fn pty_opened(
    app: &AppHandle,
    id: u32,
    owner: &str,
    leaf: Option<u32>,
    tab: Option<u32>,
) {
    update_window(app, owner, |model| (model.open(id, leaf, tab), ()));
}

fn update_pty(app: &AppHandle, id: u32, apply: impl FnOnce(&mut WindowAgents, u64) -> Update) {
    let service = app.state::<AgentService>();
    let mut registry = service.lock();
    let Some((label, owner)) = registry
        .windows
        .iter_mut()
        .find(|(_, owner)| owner.agents.owns(id))
    else {
        return;
    };
    let now = now_ms();
    let mut update = apply(&mut owner.agents, now);
    app.state::<super::turns::Turns>().pane(app, id, owner.agents.agent(id));
    name_custom(app, &mut update);
    let schedule_expiry = update.schedule_expiry;
    let effect = owner
        .commit(&app.state::<StateStream>(), label, update, now, || {
            agent_notification::settings(app)
        })
        .map(|effect| (label.clone(), effect));
    let start_timer = schedule_expiry && !registry.expiry_running;
    if start_timer {
        registry.expiry_running = true;
    }
    drop(registry);
    if start_timer {
        let app = app.clone();
        tauri::async_runtime::spawn(async move { expire_finished(app).await });
    }
    if let Some((label, effect)) = effect {
        agent_notification::deliver(app, &label, effect);
    }
}

async fn expire_finished(app: AppHandle) {
    let service = app.state::<AgentService>();
    loop {
        let delay = {
            let mut registry = service.lock();
            let now = elapsed_ms();
            let mut next: Option<u64> = None;
            for (label, owner) in &mut registry.windows {
                let update = owner.agents.expire(now);
                publish(&app.state::<StateStream>(), label, &owner.agents, update);
                if let Some(deadline) = owner.agents.next_expiry() {
                    next = Some(next.map_or(deadline, |at| at.min(deadline)));
                }
            }
            let Some(deadline) = next else {
                registry.expiry_running = false;
                return;
            };
            Duration::from_millis(deadline.saturating_sub(now).min(6_000))
        };
        tokio::time::sleep(delay).await;
    }
}

pub(super) fn pty_closed(app: &AppHandle, id: u32) {
    update_pty(app, id, |model, _| model.close(id));
    // Also when its window went first and nobody owns the terminal any more.
    app.state::<super::turns::Turns>().pane(app, id, None);
}

pub(super) fn signal(
    app: &AppHandle,
    id: u32,
    kind: SignalKind,
    agent: Option<&str>,
    link: &super::pty::agent_detect::AgentLink,
) {
    update_pty(app, id, |model, at| {
        // The other thread was faster: an exit of a replaced agent, or a start
        // found in the foreground after that command ended.
        if kind == SignalKind::Exited && link.is_armed()
            || kind == SignalKind::Started && !link.is_armed()
        {
            return Update::default();
        }
        model.apply(
            id,
            ModelEvent::Signal {
                id,
                kind,
                agent,
                at,
            },
            elapsed_ms(),
        )
    });
}

pub(super) fn hook(
    app: &AppHandle,
    event: &AgentEvent,
    link: &super::pty::agent_detect::AgentLink,
    run: Option<u64>,
) {
    // Bind the authenticated hook to the live pane/instance before trusting
    // its session id: a stale generation (replay, renderer rebuild, a dead
    // run) must never overwrite the leaf's resumable identity.
    let bound = run.is_some_and(|run| link.is_current_run(run));
    if bound {
        record_leaf_session(app, event, None);
    }
    update_pty(app, event.pty_id, |model, _| {
        if !bound {
            return Update::default();
        }
        model.apply(event.pty_id, ModelEvent::Hook(event), elapsed_ms())
    });
}

/// Decides what a validated (current-run) hook update should do to the
/// leaf's `session:{agent,sessionId}` identity, kept separate from the
/// shell `session_id`.
///
/// Pure: the caller binds the authenticated hook to the live pane/
/// instance (current-run check in `hook`) and performs at most one write
/// through I's sole writer (`workspace_state` `set_leaf_session` —
/// requested from I; it does not exist in the Solid workspace model yet).
/// Quit retains the resumable identity; a confirmed `SessionEnd` clears
/// only a matching session. Duplicate hooks with the same id are `Noop`,
/// so a replay never rewrites. Nothing is launched.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum LeafSessionAction {
    Noop,
    Set { agent: String, session_id: String },
    Clear,
}

pub(crate) fn leaf_session_action(
    event: &AgentEvent,
    current: Option<&str>,
    session_ending: bool,
) -> LeafSessionAction {
    use terax_control_protocol::hook::HookKind;
    let Some(session_id) = event.facts.session_id.as_deref() else {
        return LeafSessionAction::Noop;
    };
    if !agent_resume::valid_session_id(session_id) {
        return LeafSessionAction::Noop;
    }
    if matches!(event.facts.kind, HookKind::SessionEnd) {
        // Quit keeps the identity; a confirmed end clears only a match.
        return if !session_ending && current == Some(session_id) {
            LeafSessionAction::Clear
        } else {
            LeafSessionAction::Noop
        };
    }
    if current == Some(session_id) {
        LeafSessionAction::Noop // duplicate hook: never rewrite
    } else {
        LeafSessionAction::Set {
            agent: event.agent.as_str().to_string(),
            session_id: session_id.to_string(),
        }
    }
}

/// Records the leaf session through I's sole writer, once the hook is
/// bound to the live pane/instance. Until I lands `set_leaf_session` on
/// the workspace session, this is a no-op read of the current value:
/// resume must never fire from an unvalidated or stale id, so failing
/// closed (no write) is the correct interim behavior.
fn record_leaf_session(app: &AppHandle, event: &AgentEvent, _instance: Option<&str>) {
    let current = current_leaf_session(app, event.pty_id);
    match leaf_session_action(event, current.as_deref(), session_ending_now(app)) {
        LeafSessionAction::Noop => {}
        LeafSessionAction::Clear => {
            app.state::<super::workspace_state::WorkspaceService>()
                .set_leaf_session(app, event.pty_id, None);
        }
        LeafSessionAction::Set { agent, session_id } => {
            app.state::<super::workspace_state::WorkspaceService>().set_leaf_session(
                app,
                event.pty_id,
                Some(terax_state::workspace::AgentSessionRef { agent, session_id }),
            );
        }
    }
}

fn current_leaf_session(app: &AppHandle, pty_id: u32) -> Option<String> {
    app.state::<super::workspace_state::WorkspaceService>()
        .current_leaf_session(pty_id)
}

/// True while the app is quitting (retain resumable identity). Wired to
/// the quit seam in lib.rs (`RunEvent::Exit`); fails safe (false) until
/// that point so a confirmed `SessionEnd` may clear a matching session.
fn session_ending_now(_app: &AppHandle) -> bool {
    super::workspace_state::session_ending()
}

pub(crate) fn reset_focus(app: &AppHandle, label: &str) {
    if let Some(owner) = app.state::<AgentService>().lock().windows.get_mut(label) {
        owner.focus = None;
    }
}

pub(crate) fn move_terminal(app: &AppHandle, id: u32, label: &str) {
    let service = app.state::<AgentService>();
    let mut registry = service.lock();
    let windows = &mut registry.windows;
    let Some(origin) = windows.iter().find(|(_, w)| w.agents.owns(id)).map(|(l, _)| l.clone()) else { return };
    if origin == label { return; }
    let mut source = windows.remove(&origin).unwrap();
    let target = windows.entry(label.into()).or_default();
    let (removed, added) = source.agents.move_to(id, &mut target.agents);
    let stream = app.state::<StateStream>();
    publish(&stream, &origin, &source.agents, removed);
    publish(&stream, label, &target.agents, added);
    windows.insert(origin, source);
}

pub(crate) fn close_window(app: &AppHandle, label: &str) {
    let service = app.state::<AgentService>();
    let mut registry = service.lock();
    if label.starts_with("space-") {
        if let Some(source) = registry.windows.remove(label) {
            let mut agents = source.agents;
            let main = registry.windows.entry("main".into()).or_default();
            for id in agents.terminal_ids() {
                let (_, added) = agents.move_to(id, &mut main.agents);
                publish(&app.state::<StateStream>(), "main", &main.agents, added);
            }
        }
    } else {
        registry.windows.remove(label);
    }
    app.state::<StateStream>().forget_private_topics(label);
}

#[cfg(test)]
mod tests {
    use super::*;
    use terax_control_protocol::hook::{AgentName, HookFacts, HookKind};

    fn event(kind: HookKind, session_id: Option<&str>) -> AgentEvent {
        AgentEvent {
            pane_id: 1,
            pty_id: 7,
            agent: AgentName::Claude,
            facts: {
                let mut facts = HookFacts::new(kind);
                facts.session_id = session_id.map(str::to_string);
                facts
            },
            at: 0,
        }
    }

    #[test]
    fn a_tab_shown_in_a_browser_keeps_its_agent_and_says_when_it_is_silent() {
        use crate::modules::web_remote::tabs::RemoteTabEntry;
        let service = AgentService::default();
        let mut agents = WindowAgents::default();
        let _ = agents.open(7, Some(3), Some(5));
        let _ = agents.apply(
            7,
            ModelEvent::Signal { id: 7, kind: SignalKind::Started, agent: Some("codex"), at: 1 },
            1,
        );
        service.lock().windows.insert("main".into(), Owner { agents, focus: None });
        let tab = serde_json::from_value(serde_json::json!({
            "id": 5, "title": "t", "kind": "terminal",
            "panes": [{ "leafId": 3, "ptyId": 7, "active": true }],
        }))
        .unwrap();
        let mut entries = [RemoteTabEntry { window: "remote-1".into(), tab }];
        service.project_tabs(entries.iter_mut());
        let agent = entries[0].tab.agent.as_ref().unwrap();
        assert_eq!((agent.kind.as_deref(), agent.state.as_str()), (Some("codex"), "idle"));
        assert!(agent.silent);
    }

    #[test]
    fn a_listed_terminal_names_its_agent_its_state_and_its_last_output() {
        use crate::modules::web_remote::tabs::RemoteTabEntry;
        let service = AgentService::default();
        let mut agents = WindowAgents::default();
        let _ = agents.open(7, Some(3), Some(5));
        let _ = agents.open(8, Some(4), Some(6));
        let mut signal = |kind, agent, at| {
            let _ = agents.apply(7, ModelEvent::Signal { id: 7, kind, agent, at }, at);
        };
        signal(SignalKind::Started, Some("freebuff"), 1);
        signal(SignalKind::Quiet(9), None, 70);
        service.lock().windows.insert("main".into(), Owner { agents, focus: None });

        let mut rows = serde_json::json!([
            { "tabId": 5, "paneId": 3 }, { "tabId": 6, "paneId": 4 }, { "tabId": 5, "paneId": 4 },
        ]);
        service.describe_terminals(&mut rows, |pty| Some(u64::from(pty) * 100));
        assert_eq!(rows, serde_json::json!([
            { "tabId": 5, "paneId": 3, "agent": { "name": "freebuff", "state": "quiet" },
              "lastOutputAt": 700 },
            { "tabId": 6, "paneId": 4, "lastOutputAt": 800 },
            { "tabId": 5, "paneId": 4 },
        ]));

        let tab = serde_json::from_value(serde_json::json!({
            "id": 5, "title": "t", "kind": "terminal",
            "panes": [{ "leafId": 3, "ptyId": 7, "active": true }],
        }))
        .unwrap();
        let mut entries = [RemoteTabEntry { window: "main".into(), tab }];
        service.project_tabs(entries.iter_mut());
        let agent = entries[0].tab.agent.as_ref().unwrap();
        assert_eq!((agent.kind.as_deref(), agent.state.as_str()), (Some("freebuff"), "quiet"));
        assert_eq!(agent.quiet_since, Some(9));
        assert!(agent.silent);
    }

    #[test]
    fn a_split_tab_lists_the_leaf_the_agent_runs_in() {
        use crate::modules::web_remote::tabs::RemoteTabEntry;
        let service = AgentService::default();
        let mut agents = WindowAgents::default();
        let _ = agents.open(7, Some(3), Some(5));
        let _ = agents.open(8, Some(4), Some(5));
        let _ = agents.apply(
            7,
            ModelEvent::Signal { id: 7, kind: SignalKind::Started, agent: Some("codex"), at: 1 },
            1,
        );
        service.lock().windows.insert("main".into(), Owner { agents, focus: None });
        let tab = serde_json::from_value(serde_json::json!({
            "id": 5, "title": "t", "kind": "terminal",
            "panes": [
                { "leafId": 4, "ptyId": 8, "active": true },
                { "leafId": 3, "ptyId": 7, "active": false },
            ],
        }))
        .unwrap();
        let mut entries = [RemoteTabEntry { window: "remote-1".into(), tab }];
        service.project_tabs(entries.iter_mut());
        let agent = entries[0].tab.agent.as_ref().unwrap();
        assert_eq!(agent.pane, Some(3));
    }

    #[test]
    fn a_space_window_keeps_its_agent_in_the_tab_list() {
        use crate::modules::web_remote::tabs::RemoteTabEntry;
        let service = AgentService::default();
        let mut agents = WindowAgents::default();
        let _ = agents.open(7, Some(3), Some(5));
        let _ = agents.apply(
            7,
            ModelEvent::Signal { id: 7, kind: SignalKind::Started, agent: Some("codex"), at: 1 },
            1,
        );
        service.lock().windows.insert("space-s".into(), Owner { agents, focus: None });
        service.lock().windows.insert(
            "main".into(),
            Owner { agents: WindowAgents::default(), focus: None },
        );
        let tab = serde_json::from_value(serde_json::json!({
            "id": 5, "title": "t", "kind": "terminal",
            "panes": [{ "leafId": 3, "ptyId": 7, "active": true }],
        }))
        .unwrap();
        let mut entries = [RemoteTabEntry { window: "space-s".into(), tab }];
        service.project_tabs(entries.iter_mut());
        let agent = entries[0].tab.agent.as_ref().unwrap();
        assert_eq!((agent.kind.as_deref(), agent.state.as_str()), (Some("codex"), "idle"));
    }

    #[test]
    fn duplicate_hooks_never_rewrite_and_stale_ids_are_ignored() {
        let e = event(HookKind::Prompt, Some("sess-1"));
        assert_eq!(
            leaf_session_action(&e, Some("sess-1"), false),
            LeafSessionAction::Noop
        );
        assert_eq!(
            leaf_session_action(&e, None, false),
            LeafSessionAction::Set {
                agent: "claude".into(),
                session_id: "sess-1".into()
            }
        );
        let bad = event(HookKind::Prompt, Some("-x"));
        assert_eq!(
            leaf_session_action(&bad, None, false),
            LeafSessionAction::Noop
        );
        let none = event(HookKind::Prompt, None);
        assert_eq!(
            leaf_session_action(&none, Some("sess-1"), false),
            LeafSessionAction::Noop
        );
    }

    #[test]
    fn confirmed_end_clears_only_a_match_and_quit_keeps_identity() {
        let end = event(HookKind::SessionEnd, Some("sess-1"));
        assert_eq!(
            leaf_session_action(&end, Some("sess-1"), false),
            LeafSessionAction::Clear
        );
        assert_eq!(
            leaf_session_action(&end, Some("sess-1"), true),
            LeafSessionAction::Noop
        );
        assert_eq!(
            leaf_session_action(&end, Some("other"), false),
            LeafSessionAction::Noop
        );
    }
}

#[tauri::command]
#[specta::specta]
pub async fn agent_focus(webview: Webview, focus: AgentFocus) -> Result<(), String> {
    if focus.visible_leaves.len() > 256
        || focus
            .focused_leaf
            .is_some_and(|leaf| !focus.visible_leaves.contains(&leaf))
    {
        return Err("invalid visible agent leaves".into());
    }
    let service = webview.state::<AgentService>();
    let mut registry = service.lock();
    if webview
        .app_handle()
        .get_webview_window(webview.label())
        .is_none()
    {
        return Err("agent focus window is unavailable".into());
    }
    registry
        .windows
        .entry(webview.label().into())
        .or_default()
        .focus = Some(focus);
    Ok(())
}

#[derive(Deserialize, Type)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum AgentAcknowledgement {
    Activity {
        #[serde(rename = "ptyIds")]
        pty_ids: Vec<u32>,
    },
    ReadHistory,
    ClearHistory,
    Dismiss {
        id: String,
    },
    Mute {
        #[serde(rename = "tabId")]
        tab_id: u32,
        #[serde(rename = "leafId")]
        leaf_id: u32,
        muted: bool,
    },
    Skip,
    Undo {
        token: String,
    },
}

#[tauri::command]
#[specta::specta]
pub async fn agent_acknowledge(
    webview: Webview,
    acknowledgement: AgentAcknowledgement,
) -> Result<(), String> {
    if matches!(&acknowledgement, AgentAcknowledgement::Activity { pty_ids } if pty_ids.len() > 256)
    {
        return Err("too many agent acknowledgements".into());
    }
    update_window(webview.app_handle(), webview.label(), |model| {
        let now = now_ms();
        let update = match acknowledgement {
            AgentAcknowledgement::Activity { pty_ids } => model.acknowledge(&pty_ids, now),
            AgentAcknowledgement::ReadHistory => Update {
                summary_changed: model.notifications.mark_all_read(),
                ..Default::default()
            },
            AgentAcknowledgement::ClearHistory => Update {
                summary_changed: model.notifications.clear(),
                ..Default::default()
            },
            AgentAcknowledgement::Dismiss { .. }
            | AgentAcknowledgement::Mute { .. }
            | AgentAcknowledgement::Skip
            | AgentAcknowledgement::Undo { .. } => {
                return (Update::default(), Err("not ready".into()));
            }
        };
        (update, Ok(()))
    })
}
