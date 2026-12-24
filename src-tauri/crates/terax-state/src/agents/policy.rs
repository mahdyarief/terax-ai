use std::collections::VecDeque;

use serde::{Deserialize, Serialize};
use specta::Type;

const COOLDOWN_MS: u64 = 2_000;
const MAX_RECENT: usize = 64;
const MAX_HISTORY: usize = 50;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum NotificationKind {
    Attention,
    Finished,
    Error,
    /// The program ended; what became of its work is not known.
    Ended,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum AgentSource {
    Terminal,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum NotificationDelivery {
    Native,
    Toast,
    Bell,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct NotificationFocus {
    pub focused: bool,
    pub visible: bool,
}

#[derive(Clone, Copy, Debug)]
pub struct NotificationSettings {
    pub enabled: bool,
    pub sound: bool,
}

impl Default for NotificationSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            sound: true,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NotificationTarget {
    pub source: AgentSource,
    pub agent: String,
    pub kind: NotificationKind,
    pub tab_id: Option<u32>,
    pub leaf_id: u32,
}

#[derive(Debug)]
pub struct NotificationIntent {
    pub target: NotificationTarget,
    pub title: String,
    pub body: Option<String>,
}

impl NotificationIntent {
    pub fn terminal(
        agent: &str,
        kind: NotificationKind,
        tab_id: Option<u32>,
        leaf_id: u32,
        tab_title: Option<&str>,
    ) -> Self {
        let name = display_agent(agent);
        let title = match kind {
            NotificationKind::Attention => format!("{name} needs your input"),
            NotificationKind::Finished => format!("{name} finished"),
            NotificationKind::Error => format!("{name} run failed"),
            NotificationKind::Ended => format!("{name} ended"),
        };
        Self {
            target: NotificationTarget {
                source: AgentSource::Terminal,
                agent: agent.to_owned(),
                kind,
                tab_id,
                leaf_id,
            },
            title,
            body: tab_title.map(str::to_owned),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum NotificationGroup {
    Needs,
    #[default]
    New,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AgentNotification {
    #[serde(flatten)]
    pub target: NotificationTarget,
    pub id: String,
    pub at: u64,
    pub read: bool,
    #[serde(default)]
    pub group: NotificationGroup,
    #[serde(default)]
    pub muted: bool,
    pub title: String,
    pub body: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct NotificationEffect {
    pub notification: AgentNotification,
    pub delivery: NotificationDelivery,
    pub sound: bool,
}

impl NotificationEffect {
    pub fn play_sound(&self, native_requested: bool) -> bool {
        self.sound
            && match self.delivery {
                NotificationDelivery::Native => native_requested,
                NotificationDelivery::Toast => true,
                NotificationDelivery::Bell => false,
            }
    }

    pub fn native_body(&self) -> &str {
        self.notification
            .body
            .as_deref()
            .unwrap_or(&self.notification.target.agent)
    }
}

#[derive(Default)]
pub struct NotificationState {
    recent: VecDeque<(NotificationTarget, u64)>,
    history: VecDeque<AgentNotification>,
    sequence: u64,
}

impl NotificationState {
    pub fn route(
        &mut self,
        intent: NotificationIntent,
        focus: NotificationFocus,
        settings: NotificationSettings,
        now: u64,
    ) -> Option<NotificationEffect> {
        if !settings.enabled {
            return None;
        }
        let allow_toast = intent.target.kind != NotificationKind::Finished;
        let delivery = delivery(focus, allow_toast)?;
        if !self.admit(&intent.target, now) {
            return None;
        }
        self.sequence += 1;
        let notification = AgentNotification {
            target: intent.target,
            id: format!("n{}", self.sequence),
            at: now,
            read: false,
            group: NotificationGroup::default(),
            muted: false,
            title: intent.title,
            body: intent.body,
        };
        if self.history.len() == MAX_HISTORY {
            self.history.pop_back();
        }
        self.history.push_front(notification.clone());
        Some(NotificationEffect {
            notification,
            delivery,
            sound: settings.sound && delivery != NotificationDelivery::Bell,
        })
    }

    fn admit(&mut self, target: &NotificationTarget, now: u64) -> bool {
        if let Some(index) = self.recent.iter().position(|(key, _)| key == target) {
            let previous = self.recent[index].1;
            if now
                .checked_sub(previous)
                .is_some_and(|delta| delta < COOLDOWN_MS)
            {
                return false;
            }
            self.recent.remove(index);
        }
        if self.recent.len() == MAX_RECENT {
            self.recent.pop_front();
        }
        self.recent.push_back((target.clone(), now));
        true
    }

    pub fn history(&self) -> &VecDeque<AgentNotification> {
        &self.history
    }

    pub fn mark_all_read(&mut self) -> bool {
        let mut changed = false;
        for entry in &mut self.history {
            changed |= !entry.read;
            entry.read = true;
        }
        changed
    }

    pub fn clear(&mut self) -> bool {
        let changed = !self.history.is_empty();
        self.history.clear();
        changed
    }
}

fn delivery(focus: NotificationFocus, allow_toast: bool) -> Option<NotificationDelivery> {
    match (focus.focused, focus.visible, allow_toast) {
        (true, true, _) => None,
        (false, _, _) => Some(NotificationDelivery::Native),
        (true, false, true) => Some(NotificationDelivery::Toast),
        (true, false, false) => Some(NotificationDelivery::Bell),
    }
}

pub fn display_agent(agent: &str) -> String {
    match agent.to_ascii_lowercase().as_str() {
        "" => "Agent".to_owned(),
        "claude" => "Claude Code".to_owned(),
        "codex" => "Codex".to_owned(),
        "gemini" => "Gemini".to_owned(),
        "pi" => "Pi".to_owned(),
        "opencode" => "OpenCode".to_owned(),
        "grok" => "Grok".to_owned(),
        "openclaude" => "OpenClaude".to_owned(),
        "commandcode" => "CommandCode".to_owned(),
        "kilo" => "Kilo Code".to_owned(),
        "terax" => "Terax".to_owned(),
        _ => {
            let mut chars = agent.chars();
            let first = chars.next().expect("empty label handled above");
            let mut name: String = first.to_uppercase().collect();
            name.push_str(chars.as_str());
            name
        }
    }
}

#[cfg(test)]
#[path = "tests/policy.rs"]
mod tests;
