//! The cards of a Space, after upstream Terax 1.0.1. Tabs stay in `Space::tabs`;
//! this tree only says which card shows them, and is repaired from that list.

use super::pane::{equal_ratios, normalized_ratios, PaneDirection, SplitDir};
use super::*;
use specta_typescript::Number;

pub const MAX_CARDS: usize = 4;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    pub tabs: Vec<TabId>,
    pub active_tab_id: TabId,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum WorkspaceLayout {
    Card(Card),
    Split {
        id: u32,
        dir: SplitDir,
        children: Vec<WorkspaceLayout>,
        #[specta(type = Vec<Number>)]
        ratios: Vec<f64>,
    },
}

impl WorkspaceLayout {
    fn cards(&self) -> Vec<&Card> {
        match self {
            Self::Card(card) => vec![card],
            Self::Split { children, .. } => children.iter().flat_map(Self::cards).collect(),
        }
    }

    /// The tab in front of each card.
    pub fn front(&self) -> Vec<TabId> {
        self.cards().iter().map(|card| card.active_tab_id).collect()
    }

    fn card_mut(&mut self, id: TabId) -> Option<&mut Card> {
        match self {
            Self::Card(card) => card.tabs.contains(&id).then_some(card),
            Self::Split { children, .. } => children.iter_mut().find_map(|c| c.card_mut(id)),
        }
    }

    fn ratios_mut(&mut self, split: u32) -> Option<&mut Vec<f64>> {
        let Self::Split { id, children, ratios, .. } = self else {
            return None;
        };
        if *id == split {
            return Some(ratios);
        }
        children.iter_mut().find_map(|c| c.ratios_mut(split))
    }

    fn max_split_id(&self) -> u32 {
        match self {
            Self::Card(_) => 0,
            Self::Split { id, children, .. } => {
                children.iter().map(Self::max_split_id).max().unwrap_or(0).max(*id)
            }
        }
    }

    /// Drops the tabs that are gone, and every card and split left without any.
    fn retain(mut self, keep: &impl Fn(TabId) -> bool) -> Option<Self> {
        match &mut self {
            Self::Card(card) => {
                card.tabs.retain(|id| keep(*id));
                (!card.tabs.is_empty()).then_some(self)
            }
            Self::Split { children, ratios, .. } => {
                let mut weights = Vec::new();
                *children = std::mem::take(children)
                    .into_iter()
                    .zip(ratios.iter())
                    .filter_map(|(child, ratio)| {
                        let child = child.retain(keep)?;
                        weights.push(*ratio);
                        Some(child)
                    })
                    .collect();
                match children.len() {
                    0 => None,
                    1 => children.pop(),
                    n => {
                        *ratios = normalized_ratios(&weights, n).unwrap_or_else(|| equal_ratios(n));
                        Some(self)
                    }
                }
            }
        }
    }

    fn insert(&mut self, target: TabId, new_id: u32, card: Card, edge: PaneDirection) {
        let dir = match edge {
            PaneDirection::Left | PaneDirection::Right => SplitDir::Row,
            PaneDirection::Up | PaneDirection::Down => SplitDir::Col,
        };
        let after = matches!(edge, PaneDirection::Right | PaneDirection::Down);
        if let Self::Split { dir: own, children, ratios, .. } = self {
            let Some(at) = children.iter_mut().position(|c| c.card_mut(target).is_some()) else {
                return;
            };
            if *own == dir && matches!(children[at], Self::Card(_)) {
                // The new card takes half of its neighbour; the others keep their size.
                ratios[at] /= 2.0;
                ratios.insert(at, ratios[at]);
                children.insert(at + usize::from(after), Self::Card(card));
            } else {
                children[at].insert(target, new_id, card, edge);
            }
            return;
        }
        let mut children = vec![self.clone()];
        children.insert(usize::from(after), Self::Card(card));
        *self = Self::Split { id: new_id, dir, children, ratios: equal_ratios(2) };
    }
}

impl Space {
    /// The tree with every tab in `tabs` in exactly one card, or `None` for a
    /// single card. `active` is the tab in front, which a browser page chooses itself.
    pub fn card_layout(&self, tabs: &[TabId], active: Option<TabId>) -> Option<WorkspaceLayout> {
        let mut layout = self.cards.clone()?.retain(&|id| tabs.contains(&id))?;
        let known: HashSet<_> = layout.cards().iter().flat_map(|c| c.tabs.clone()).collect();
        // A new tab joins the card used last.
        let home = self
            .page_tab
            .into_iter()
            .chain(self.tab_mru.iter().copied())
            .find(|id| known.contains(id))
            .unwrap_or(layout.cards()[0].tabs[0]);
        let joined: Vec<_> = tabs.iter().copied().filter(|id| !known.contains(id)).collect();
        layout.card_mut(home)?.tabs.extend(joined);
        self.settle(&mut layout, tabs, active);
        matches!(layout, WorkspaceLayout::Split { .. }).then_some(layout)
    }

    /// Whether one strip shows both tabs.
    pub(super) fn same_card(&self, tab: TabId, other: TabId) -> bool {
        self.cards.as_ref().is_none_or(|layout| {
            layout.cards().iter().any(|c| c.tabs.contains(&tab) && c.tabs.contains(&other))
        })
    }

    /// A page chooses its tab without changing the one the desktop shows.
    pub fn use_card_of(&mut self, tab: TabId) {
        self.page_tab = Some(tab);
    }

    fn settle(&self, layout: &mut WorkspaceLayout, order: &[TabId], active: Option<TabId>) {
        match layout {
            WorkspaceLayout::Card(card) => {
                card.tabs.sort_by_key(|id| order.iter().position(|tab| tab == id));
                if let Some(id) = active.filter(|id| card.tabs.contains(id)) {
                    card.active_tab_id = id;
                } else if !card.tabs.contains(&card.active_tab_id) {
                    let recent = self.tab_mru.iter().copied().find(|id| card.tabs.contains(id));
                    card.active_tab_id = recent.unwrap_or(card.tabs[0]);
                }
            }
            WorkspaceLayout::Split { children, .. } => {
                for child in children {
                    self.settle(child, order, active);
                }
            }
        }
    }

    fn tab_ids(&self) -> Vec<TabId> {
        self.tabs.iter().map(|tab| tab.id).collect()
    }

    pub(super) fn sync_cards(&mut self) {
        if self.cards.is_none() {
            return;
        }
        self.cards = self.card_layout(&self.tab_ids(), self.active_tab_id);
        // Tabs in front of another card are on screen with the active one. A Space
        // that is not shown yet keeps its shells asleep.
        if !self.tabs.iter().any(|tab| Some(tab.id) == self.active_tab_id && !tab.cold) {
            return;
        }
        for card in self.cards.iter().flat_map(WorkspaceLayout::cards) {
            if let Some(tab) = self.tabs.iter_mut().find(|tab| tab.id == card.active_tab_id) {
                tab.cold = false;
            }
        }
    }

    /// Puts `tab` in the card of `target`, both in this Space.
    pub(super) fn join_card(&mut self, tab: TabId, target: TabId) {
        let Some(layout) = self.cards.take() else {
            return;
        };
        if let Some(mut layout) = layout.retain(&|id| id != tab) {
            if let Some(card) = layout.card_mut(target) {
                card.tabs.push(tab);
            }
            self.cards = Some(layout);
        }
    }

    fn split_card(&mut self, tab: TabId, target: TabId, edge: PaneDirection) -> Result<(), WorkspaceError> {
        let ids = self.tab_ids();
        let layout = self.card_layout(&ids, self.active_tab_id).unwrap_or(WorkspaceLayout::Card(Card {
            active_tab_id: self.active_tab_id.unwrap_or(target),
            tabs: ids,
        }));
        // Its own card moves whole, so the anchor must be a tab that stays.
        let anchor = layout
            .cards()
            .into_iter()
            .find(|card| card.tabs.contains(&target))
            .and_then(|card| card.tabs.iter().copied().find(|id| *id != tab))
            .ok_or(WorkspaceError::InvalidValue)?;
        let id = layout.max_split_id().checked_add(1).ok_or(WorkspaceError::IdExhausted)?;
        let mut layout = layout.retain(&|id| id != tab).ok_or(WorkspaceError::InvalidValue)?;
        if layout.cards().len() >= MAX_CARDS {
            return Err(WorkspaceError::InvalidValue);
        }
        layout.insert(anchor, id, Card { tabs: vec![tab], active_tab_id: tab }, edge);
        self.cards = Some(layout);
        Ok(())
    }

    /// Tab ids become positions among the saved tabs, as `activeTabIndex` is.
    pub(super) fn saved_cards(&self, saved: &[TabId]) -> Option<WorkspaceLayout> {
        let mut layout = self.card_layout(saved, None)?;
        layout.map_ids(&|id| saved.iter().position(|tab| *tab == id).unwrap_or(0) as u32);
        Some(layout)
    }

    /// A tree this build cannot use is ignored: the tabs then share one card.
    pub(super) fn load_cards(&mut self, value: serde_json::Value) {
        let Ok(mut layout) = serde_json::from_value::<WorkspaceLayout>(value) else {
            return;
        };
        let ids = self.tab_ids();
        layout.map_ids(&|index| ids.get(index as usize).copied().unwrap_or(0));
        let mut seen = HashSet::new();
        if layout.valid(&mut seen, &mut HashSet::new()) && layout.cards().len() <= MAX_CARDS {
            self.cards = Some(layout);
            self.cards = self.card_layout(&ids, self.active_tab_id);
        }
    }
}

impl WorkspaceLayout {
    fn map_ids(&mut self, to: &impl Fn(u32) -> u32) {
        match self {
            Self::Card(card) => {
                card.tabs.iter_mut().for_each(|id| *id = to(*id));
                card.active_tab_id = to(card.active_tab_id);
            }
            Self::Split { children, .. } => children.iter_mut().for_each(|c| c.map_ids(to)),
        }
    }

    fn valid(&self, tabs: &mut HashSet<TabId>, splits: &mut HashSet<u32>) -> bool {
        match self {
            Self::Card(card) => card.tabs.iter().all(|id| tabs.insert(*id)),
            Self::Split { id, children, ratios, .. } => {
                splits.insert(*id)
                    && children.len() >= 2
                    && normalized_ratios(ratios, children.len()).is_some()
                    && children.iter().all(|c| c.valid(tabs, splits))
            }
        }
    }
}

impl Workspace {
    pub(super) fn sync_cards(&mut self) {
        self.spaces.iter_mut().for_each(Space::sync_cards);
    }

    pub(super) fn split_card(
        &mut self,
        tab: TabId,
        target: TabId,
        edge: PaneDirection,
    ) -> Result<(), WorkspaceError> {
        let (space, _) = self.tab_location(tab)?;
        if self.tab_location(target)?.0 != space {
            return Err(WorkspaceError::InvalidValue);
        }
        self.spaces[space].split_card(tab, target, edge)
    }

    pub(super) fn resize_cards(
        &mut self,
        space_id: &str,
        split: u32,
        ratios: &[f64],
    ) -> Result<(), WorkspaceError> {
        let space = self.space_index(space_id)?;
        let current = self.spaces[space]
            .cards
            .as_mut()
            .and_then(|layout| layout.ratios_mut(split))
            .ok_or(WorkspaceError::InvalidValue)?;
        *current = normalized_ratios(ratios, current.len()).ok_or(WorkspaceError::InvalidValue)?;
        Ok(())
    }
}

#[cfg(test)]
#[path = "tests/cards.rs"]
mod tests;
