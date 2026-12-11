//! Tab mutations on a space's layout, applied by the process.
//!
//! A window no longer edits its own tab list: it sends one op and renders the
//! `state` that comes back. The layout is the JSON the store already holds, so
//! a mutation is one locked read-modify-write and two views cannot interleave.
//!
//! Leaves are addressed by their depth-first position, not by an id: a
//! serialized leaf has none (the window allocates ids when it hydrates), and a
//! position is stable for the tree the caller is looking at.

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use terax_control_protocol::hook::AgentName;

use super::Document;

const TABS: &str = "tabs";
const ACTIVE_TAB_INDEX: &str = "activeTabIndex";
/// A tab whose content stays in the window (a dirty buffer, an AI diff, a git
/// view, a private shell). The store records that it exists so the monitor can
/// list it, and the file never carries it.
const LOCAL: &str = "local";

const KNOWN_KINDS: [&str; 8] = [
    "terminal",
    "editor",
    "preview",
    "markdown",
    "git-diff",
    "git-history",
    "git-commit-file",
    // Its proposed content lives only in the window, so only as `local`.
    "ai-diff",
];

/// Kinds that never exist outside the window that made them.
const LOCAL_ONLY_KINDS: [&str; 1] = ["ai-diff"];

/// What a view asks for. One op is one intent; the process answers with the
/// whole new state, so the caller has nothing to merge.
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum TabOp {
    /// A serialized tab (`SerializedTab` in the frontend). Its `id` is kept
    /// when no tab holds it (a window renders the tab under an id from its own
    /// reserved block before the op lands); otherwise the process mints one.
    /// The id used is returned either way.
    Open {
        tab: Value,
        /// Whether the new tab becomes the space's active tab. A tab opened in
        /// a space the user is not looking at does not.
        #[serde(default)]
        activate: Option<bool>,
    },
    Close {
        tab_id: u32,
    },
    Split {
        tab_id: u32,
        /// Depth-first position of the leaf to split.
        leaf: usize,
        /// `row` (side by side) or `col` (stacked).
        dir: String,
    },
    ClosePane {
        tab_id: u32,
        leaf: usize,
    },
    Rename {
        tab_id: u32,
        /// Absent or empty clears the custom title, so the tab shows what its
        /// shell or path says again.
        title: Option<String>,
    },
    Reorder {
        tab_id: u32,
        index: usize,
    },
    Activate {
        tab_id: u32,
        /// The leaf to focus inside the tab; absent keeps the tab's own.
        leaf: Option<usize>,
    },
    MoveToSpace {
        tab_id: u32,
        to_space: String,
        index: Option<usize>,
    },
    /// Pane sizes after a drag. `path` is the split's child indices from the
    /// tab's root (empty for the root itself); `sizes` are percentages, as the
    /// frontend stores them.
    Resize {
        tab_id: u32,
        path: Vec<usize>,
        sizes: Vec<Value>,
    },
    /// What a pane's window learned after the tab was opened: the shell it
    /// started (the monitor and a rescue find panes by it) and the folder the
    /// shell moved to. Absent fields are left as they are.
    SetLeaf {
        tab_id: u32,
        leaf: usize,
        #[serde(default)]
        pty_id: Option<u32>,
        #[serde(default)]
        pty_instance: Option<String>,
        #[serde(default)]
        cwd: Option<String>,
    },
    /// The agent conversation the pane runs, so a restart can resume it.
    /// Written when a hook reports a session id; `None` clears it when that
    /// session ended.
    SetLeafSession {
        tab_id: u32,
        leaf: usize,
        #[serde(default)]
        session: Option<LeafSession>,
    },
    /// The few fields of a tab a window changes in place: `path` (a file was
    /// renamed), `preview` (a preview tab was pinned), `kind` between `editor`
    /// and `markdown`, and `local` (an editor became dirty or clean).
    Patch {
        tab_id: u32,
        fields: Map<String, Value>,
    },
}

/// The agent conversation a pane runs: which agent, and the id its own CLI
/// resumes by. Stored on the leaf so a restart can type the resume command.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LeafSession {
    /// The agent as the hook protocol names it (`claude`, `codex`, …).
    pub agent: String,
    pub session_id: String,
}

/// The new state after an op. `state` is the same `state:<space>` object the
/// store holds, so a window can hydrate it without another read.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Applied {
    /// The space's version after the write. Send it back as `baseRev`.
    pub rev: u64,
    /// The id minted for `Open`; `None` for every other op.
    pub tab_id: Option<u32>,
    pub active_tab_index: u64,
    pub state: Value,
    /// Every space this op wrote (a move writes two). Never on the wire.
    #[serde(skip)]
    pub touched: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "error", rename_all = "camelCase")]
pub enum ApplyError {
    /// Another view wrote first. Reload the space; do not retry blind.
    Conflict { rev: u64 },
    /// The op does not describe something this space holds.
    Refused { reason: String },
}

impl std::fmt::Display for ApplyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Conflict { rev } => write!(f, "the space moved on (rev {rev})"),
            Self::Refused { reason } => write!(f, "{reason}"),
        }
    }
}

fn refused(reason: impl Into<String>) -> ApplyError {
    ApplyError::Refused {
        reason: reason.into(),
    }
}

/// Whether the version the caller last saw is still the space's. `None` means
/// "whatever is there", for a caller that has just loaded the space.
pub fn check_rev(base_rev: Option<u64>, current: u64) -> Result<(), ApplyError> {
    match base_rev {
        Some(base) if base != current => Err(ApplyError::Conflict { rev: current }),
        _ => Ok(()),
    }
}

fn empty_state() -> Value {
    json!({ "tabs": [], ACTIVE_TAB_INDEX: 0 })
}

fn tabs_of(state: &Value) -> &[Value] {
    state
        .get(TABS)
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[])
}

fn tabs_mut(state: &mut Value) -> Result<&mut Vec<Value>, ApplyError> {
    if !state.get(TABS).is_some_and(Value::is_array) {
        state[TABS] = Value::Array(Vec::new());
    }
    state
        .get_mut(TABS)
        .and_then(Value::as_array_mut)
        .ok_or_else(|| refused("the space's state has no tab list"))
}

fn position(tabs: &[Value], tab_id: u32) -> Option<usize> {
    tabs.iter().position(|tab| {
        tab.get("id").and_then(Value::as_u64) == Some(u64::from(tab_id))
    })
}

fn active_index(state: &Value) -> usize {
    state
        .get(ACTIVE_TAB_INDEX)
        .and_then(Value::as_u64)
        .unwrap_or(0) as usize
}

fn set_active_index(state: &mut Value, index: usize) {
    state[ACTIVE_TAB_INDEX] = Value::from(index as u64);
}

/// Applies one op to a space's state. The caller owns the locks and the rev;
/// this function either changes the state or returns an error without touching
/// it.
pub fn apply(
    doc: &mut Document,
    space_id: &str,
    op: TabOp,
    mint: &mut impl FnMut() -> u32,
) -> Result<Applied, ApplyError> {
    if !doc.has_space(space_id) {
        return Err(refused(format!("no such space: {space_id}")));
    }
    if doc.state_cloned(space_id).is_none() {
        doc.set_state(space_id, empty_state());
    }
    let mut touched = vec![space_id.to_string()];
    let mut minted = None;
    match op {
        TabOp::Open { mut tab, activate } => {
            check_new_tab(&tab)?;
            let asked = tab
                .get("id")
                .and_then(Value::as_u64)
                .and_then(|id| u32::try_from(id).ok())
                .filter(|id| *id != 0);
            let id = match asked {
                Some(id) if !doc.has_tab_id(id) => id,
                _ => unique_tab_id(doc, mint),
            };
            match tab.as_object_mut() {
                Some(object) => {
                    object.insert("id".into(), Value::from(id));
                }
                None => return Err(refused("a tab must be an object")),
            }
            let state = doc.state_mut(space_id).expect("created above");
            let tabs = tabs_mut(state)?;
            tabs.push(tab);
            if activate.unwrap_or(true) {
                let last = tabs.len().saturating_sub(1);
                set_active_index(state, last);
            }
            minted = Some(id);
        }
        TabOp::Close { tab_id } => {
            let state = doc.state_mut(space_id).expect("created above");
            close_tab(state, tab_id)?;
        }
        TabOp::Split { tab_id, leaf, dir } => {
            if dir != "row" && dir != "col" {
                return Err(refused(format!("unknown split direction: {dir}")));
            }
            let state = doc.state_mut(space_id).expect("created above");
            split_pane(state, tab_id, leaf, &dir)?;
        }
        TabOp::ClosePane { tab_id, leaf } => {
            let state = doc.state_mut(space_id).expect("created above");
            close_pane(state, tab_id, leaf)?;
        }
        TabOp::Rename { tab_id, title } => {
            let state = doc.state_mut(space_id).expect("created above");
            rename(state, tab_id, title)?;
        }
        TabOp::Reorder { tab_id, index } => {
            let state = doc.state_mut(space_id).expect("created above");
            reorder(state, tab_id, index)?;
        }
        TabOp::Activate { tab_id, leaf } => {
            let state = doc.state_mut(space_id).expect("created above");
            activate(state, tab_id, leaf)?;
        }
        TabOp::MoveToSpace {
            tab_id,
            to_space,
            index,
        } => {
            if to_space == space_id {
                let state = doc.state_mut(space_id).expect("created above");
                reorder(state, tab_id, index.unwrap_or(usize::MAX))?;
            } else {
                if !doc.has_space(&to_space) {
                    return Err(refused(format!("no such space: {to_space}")));
                }
                let (taken, from_index) = {
                    let state = doc.state_mut(space_id).expect("created above");
                    take_tab(state, tab_id)?
                };
                if doc.state_cloned(&to_space).is_none() {
                    doc.set_state(&to_space, empty_state());
                }
                {
                    let target = doc.state_mut(&to_space).expect("created above");
                    let tabs = tabs_mut(target)?;
                    let at = index.unwrap_or(tabs.len()).min(tabs.len());
                    tabs.insert(at, taken);
                }
                // The source keeps a valid active tab, the way a close does.
                {
                    let source = doc.state_mut(space_id).expect("exists");
                    let len = tabs_of(source).len();
                    let active = active_index(source);
                    let next = if len == 0 {
                        0
                    } else if from_index < active {
                        active - 1
                    } else {
                        active.min(len - 1)
                    };
                    set_active_index(source, next);
                }
                touched.push(to_space);
            }
        }
        TabOp::Resize {
            tab_id,
            path,
            sizes,
        } => {
            let state = doc.state_mut(space_id).expect("created above");
            resize(state, tab_id, &path, sizes)?;
        }
        TabOp::SetLeaf {
            tab_id,
            leaf,
            pty_id,
            pty_instance,
            cwd,
        } => {
            let state = doc.state_mut(space_id).expect("created above");
            set_leaf(state, tab_id, leaf, pty_id, pty_instance, cwd)?;
        }
        TabOp::SetLeafSession {
            tab_id,
            leaf,
            session,
        } => {
            let state = doc.state_mut(space_id).expect("created above");
            set_leaf_session(state, tab_id, leaf, session)?;
        }
        TabOp::Patch { tab_id, fields } => {
            let state = doc.state_mut(space_id).expect("created above");
            patch(state, tab_id, fields)?;
        }
    }
    let state = doc
        .state_cloned(space_id)
        .ok_or_else(|| refused("the space's state vanished"))?;
    Ok(Applied {
        rev: 0,
        tab_id: minted,
        active_tab_index: active_index(&state) as u64,
        state,
        touched,
    })
}

fn check_new_tab(tab: &Value) -> Result<(), ApplyError> {
    let kind = tab
        .get("kind")
        .and_then(Value::as_str)
        .ok_or_else(|| refused("a tab needs a kind"))?;
    if !KNOWN_KINDS.contains(&kind) {
        return Err(refused(format!("unknown tab kind: {kind}")));
    }
    if kind == "terminal" && leaf_count(tab.get("tree").unwrap_or(&Value::Null)) == 0 {
        return Err(refused("a terminal tab needs a pane"));
    }
    if let Some(local) = tab.get(LOCAL) {
        if !local.is_boolean() {
            return Err(refused("`local` must be a boolean"));
        }
    }
    if LOCAL_ONLY_KINDS.contains(&kind) && tab.get(LOCAL).and_then(Value::as_bool) != Some(true) {
        return Err(refused(format!("a {kind} tab is local to its window")));
    }
    Ok(())
}

fn unique_tab_id(doc: &Document, mint: &mut impl FnMut() -> u32) -> u32 {
    // Ids are minted high above every window's block, so a collision means a
    // persisted id from an older process; mint again rather than overwrite.
    for _ in 0..64 {
        let id = mint();
        if !doc.has_tab_id(id) {
            return id;
        }
    }
    mint()
}

fn close_tab(state: &mut Value, tab_id: u32) -> Result<(), ApplyError> {
    let index = position(tabs_of(state), tab_id)
        .ok_or_else(|| refused(format!("no tab {tab_id} in this space")))?;
    let active = active_index(state);
    let tabs = tabs_mut(state)?;
    tabs.remove(index);
    let next = if tabs.is_empty() {
        0
    } else if index < active {
        active - 1
    } else {
        active.min(tabs.len() - 1)
    };
    set_active_index(state, next);
    Ok(())
}

/// Removes a tab and hands it back, keeping the space's active index valid.
fn take_tab(state: &mut Value, tab_id: u32) -> Result<(Value, usize), ApplyError> {
    let index = position(tabs_of(state), tab_id)
        .ok_or_else(|| refused(format!("no tab {tab_id} in this space")))?;
    let tabs = tabs_mut(state)?;
    Ok((tabs.remove(index), index))
}

fn with_tab<'a>(
    state: &'a mut Value,
    tab_id: u32,
    what: &str,
) -> Result<&'a mut Value, ApplyError> {
    let index = position(tabs_of(state), tab_id)
        .ok_or_else(|| refused(format!("no tab {tab_id} in this space")))?;
    let tabs = tabs_mut(state)?;
    let tab = &mut tabs[index];
    if tab.get("kind").and_then(Value::as_str) != Some("terminal") {
        return Err(refused(format!("{what} needs a terminal tab")));
    }
    Ok(tab)
}

fn rename(state: &mut Value, tab_id: u32, title: Option<String>) -> Result<(), ApplyError> {
    let tab = with_tab(state, tab_id, "renaming")?;
    let title = title.map(|title| title.trim().to_string());
    match title.filter(|title| !title.is_empty()) {
        Some(title) => {
            tab["customTitle"] = Value::from(title);
        }
        None => {
            if let Some(object) = tab.as_object_mut() {
                object.remove("customTitle");
            }
        }
    }
    Ok(())
}

fn reorder(state: &mut Value, tab_id: u32, index: usize) -> Result<(), ApplyError> {
    let from = position(tabs_of(state), tab_id)
        .ok_or_else(|| refused(format!("no tab {tab_id} in this space")))?;
    let active = active_index(state);
    let tabs = tabs_mut(state)?;
    let tab = tabs.remove(from);
    let to = index.min(tabs.len());
    tabs.insert(to, tab);
    let next = if active == from {
        to
    } else if from < active && to >= active {
        active - 1
    } else if to <= active && from > active {
        active + 1
    } else {
        active
    };
    let next = next.min(tabs.len().saturating_sub(1));
    set_active_index(state, next);
    Ok(())
}

fn activate(state: &mut Value, tab_id: u32, leaf: Option<usize>) -> Result<(), ApplyError> {
    let index = position(tabs_of(state), tab_id)
        .ok_or_else(|| refused(format!("no tab {tab_id} in this space")))?;
    if let Some(leaf) = leaf {
        let tab = with_tab(state, tab_id, "focusing a pane in")?;
        let tree = tab
            .get_mut("tree")
            .ok_or_else(|| refused("a terminal tab needs a pane"))?;
        let leaves = leaf_count(tree);
        if leaf >= leaves {
            return Err(refused(format!(
                "the tab has {leaves} pane(s), not {}",
                leaf + 1
            )));
        }
        clear_active(tree);
        if let Some(node) = leaf_at_mut(tree, leaf, &mut 0) {
            node["active"] = Value::Bool(true);
        }
    }
    set_active_index(state, index);
    Ok(())
}

fn split_pane(state: &mut Value, tab_id: u32, leaf: usize, dir: &str) -> Result<(), ApplyError> {
    let tab = with_tab(state, tab_id, "splitting")?;
    let tree = tab
        .get_mut("tree")
        .ok_or_else(|| refused("a terminal tab needs a pane"))?;
    let leaves = leaf_count(tree);
    if leaf >= leaves {
        return Err(refused(format!(
            "the tab has {leaves} pane(s), not {}",
            leaf + 1
        )));
    }
    // The new pane starts from the leaf it split: same folder, its own shell.
    split_leaf(tree, leaf, &mut 0, dir);
    Ok(())
}

fn close_pane(state: &mut Value, tab_id: u32, leaf: usize) -> Result<(), ApplyError> {
    let tab = with_tab(state, tab_id, "closing a pane in")?;
    let tree = tab
        .get_mut("tree")
        .ok_or_else(|| refused("a terminal tab needs a pane"))?;
    let leaves = leaf_count(tree);
    if leaves <= 1 {
        return Err(refused("the last pane of a tab is the tab: close it instead"));
    }
    if leaf >= leaves {
        return Err(refused(format!(
            "the tab has {leaves} pane(s), not {}",
            leaf + 1
        )));
    }
    remove_leaf(tree, leaf, &mut 0);
    if !has_active_leaf(tree) {
        if let Some(first) = first_leaf_mut(tree) {
            first["active"] = Value::Bool(true);
        }
    }
    Ok(())
}

fn resize(
    state: &mut Value,
    tab_id: u32,
    path: &[usize],
    sizes: Vec<Value>,
) -> Result<(), ApplyError> {
    let tab = with_tab(state, tab_id, "resizing")?;
    let mut node = tab
        .get_mut("tree")
        .ok_or_else(|| refused("a terminal tab needs a pane"))?;
    for step in path {
        node = node
            .get_mut("children")
            .and_then(Value::as_array_mut)
            .and_then(|children| children.get_mut(*step))
            .ok_or_else(|| refused("that split is not in the tab"))?;
    }
    let children = node
        .get("children")
        .and_then(Value::as_array)
        .ok_or_else(|| refused("only a split has sizes"))?
        .len();
    if sizes.len() != children {
        return Err(refused(format!(
            "the split has {children} children, not {}",
            sizes.len()
        )));
    }
    if sizes.iter().any(|size| !size.is_number()) {
        return Err(refused("sizes are numbers"));
    }
    node["sizes"] = Value::Array(sizes);
    Ok(())
}

fn set_leaf(
    state: &mut Value,
    tab_id: u32,
    leaf: usize,
    pty_id: Option<u32>,
    pty_instance: Option<String>,
    cwd: Option<String>,
) -> Result<(), ApplyError> {
    if pty_id.is_none() && pty_instance.is_none() && cwd.is_none() {
        return Err(refused("a pane update names nothing to change"));
    }
    let tab = with_tab(state, tab_id, "updating a pane in")?;
    let tree = tab
        .get_mut("tree")
        .ok_or_else(|| refused("a terminal tab needs a pane"))?;
    let leaves = leaf_count(tree);
    let node = leaf_at_mut(tree, leaf, &mut 0).ok_or_else(|| {
        refused(format!("the tab has {leaves} pane(s), not {}", leaf + 1))
    })?;
    if let Some(pty_id) = pty_id {
        node["ptyId"] = Value::from(pty_id);
    }
    if let Some(instance) = pty_instance {
        node["ptyInstance"] = Value::from(instance);
    }
    if let Some(cwd) = cwd {
        node["cwd"] = Value::from(cwd);
    }
    Ok(())
}

/// Records the agent conversation of one pane, or clears it. The agent and the
/// id are validated before anything is written, so the file never holds a
/// session a restart could not resume.
fn set_leaf_session(
    state: &mut Value,
    tab_id: u32,
    leaf: usize,
    session: Option<LeafSession>,
) -> Result<(), ApplyError> {
    let session = session_value(session)?;
    let tab = with_tab(state, tab_id, "recording an agent session in")?;
    let tree = tab
        .get_mut("tree")
        .ok_or_else(|| refused("a terminal tab needs a pane"))?;
    let leaves = leaf_count(tree);
    let node = leaf_at_mut(tree, leaf, &mut 0).ok_or_else(|| {
        refused(format!("the tab has {leaves} pane(s), not {}", leaf + 1))
    })?;
    match session {
        Some(session) => node["session"] = session,
        None => {
            if let Some(object) = node.as_object_mut() {
                object.remove("session");
            }
        }
    }
    Ok(())
}

/// The value `set_leaf_session` stores for a session, once the agent and the id
/// are checked. `None` is a pane that names no session.
pub fn session_value(session: Option<LeafSession>) -> Result<Option<Value>, ApplyError> {
    match session {
        Some(session) => {
            let agent = AgentName::parse(&session.agent)
                .ok_or_else(|| refused(format!("unknown agent {}", session.agent)))?;
            if !crate::modules::agent_resume::valid_session_id(&session.session_id) {
                return Err(refused("the session id is not one an agent gives"));
            }
            Ok(Some(
                json!({ "agent": agent.as_str(), "sessionId": session.session_id }),
            ))
        }
        None => Ok(None),
    }
}

/// The agent conversation a pane has recorded, as `session_value` stores it.
pub fn stored_session(state: &Value, tab_id: u32, leaf: usize) -> Option<Value> {
    let index = position(tabs_of(state), tab_id)?;
    let mut seen = 0;
    leaf_at(tabs_of(state)[index].get("tree")?, leaf, &mut seen)
        .and_then(|node| node.get("session"))
        .cloned()
}

/// Whether recording `session` would write nothing, because the pane already
/// names it (or already names none, when clearing). A write bumps the space's
/// version and makes every window reload, so a hook that repeats the same
/// session must not reach `apply`.
pub fn session_is_already(
    state: &Value,
    tab_id: u32,
    leaf: usize,
    session: Option<LeafSession>,
) -> bool {
    match session_value(session) {
        Ok(wanted) => stored_session(state, tab_id, leaf) == wanted,
        Err(_) => false,
    }
}

/// The tab and leaf (depth-first position) that show shell `pty_id` of run
/// `instance`, in a space's state. A shell of an earlier run is skipped: its id
/// may name another one now.
pub fn find_leaf_of_pty(
    state: &Value,
    pty_id: u32,
    instance: &str,
) -> Option<(u32, usize)> {
    fn walk(tree: &Value, pty_id: u32, instance: &str, at: &mut usize) -> Option<usize> {
        match tree.get("kind").and_then(Value::as_str) {
            Some("leaf") => {
                let position = *at;
                *at += 1;
                let live = tree.get("ptyInstance").and_then(Value::as_str) == Some(instance);
                (live && tree.get("ptyId").and_then(Value::as_u64) == Some(u64::from(pty_id)))
                    .then_some(position)
            }
            Some("split") => tree
                .get("children")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .find_map(|child| walk(child, pty_id, instance, at)),
            _ => None,
        }
    }
    tabs_of(state).iter().find_map(|tab| {
        let tab_id = tab.get("id").and_then(Value::as_u64)?;
        let tab_id = u32::try_from(tab_id).ok()?;
        let mut at = 0;
        let leaf = walk(tab.get("tree")?, pty_id, instance, &mut at)?;
        Some((tab_id, leaf))
    })
}

/// Checks every field before writing any, so a refused patch changes nothing.
fn patch(state: &mut Value, tab_id: u32, fields: Map<String, Value>) -> Result<(), ApplyError> {
    if fields.is_empty() {
        return Err(refused("a patch names nothing to change"));
    }
    let index = position(tabs_of(state), tab_id)
        .ok_or_else(|| refused(format!("no tab {tab_id} in this space")))?;
    let kind = tabs_of(state)[index]
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    for (key, value) in &fields {
        match key.as_str() {
            "path" if !value.is_string() => return Err(refused("`path` is a string")),
            "path" if !matches!(kind.as_str(), "editor" | "markdown" | "git-diff" | "ai-diff") => {
                return Err(refused(format!("a {kind} tab has no path")));
            }
            "preview" if !value.is_boolean() => return Err(refused("`preview` is a boolean")),
            "preview" if !matches!(kind.as_str(), "editor" | "git-diff") => {
                return Err(refused(format!("a {kind} tab is never a preview")));
            }
            "kind" => {
                let to = value.as_str().unwrap_or_default();
                if !matches!(kind.as_str(), "editor" | "markdown")
                    || !matches!(to, "editor" | "markdown")
                {
                    return Err(refused("only an editor and a markdown view trade kinds"));
                }
            }
            LOCAL if !value.is_boolean() => return Err(refused("`local` must be a boolean")),
            LOCAL if value == &Value::Bool(false) && LOCAL_ONLY_KINDS.contains(&kind.as_str()) => {
                return Err(refused(format!("a {kind} tab is local to its window")));
            }
            "path" | "preview" | LOCAL => {}
            other => return Err(refused(format!("`{other}` is not a field a view patches"))),
        }
    }
    let tab = &mut tabs_mut(state)?[index];
    for (key, value) in fields {
        tab[key.as_str()] = value;
    }
    Ok(())
}

fn leaf_count(node: &Value) -> usize {
    match node.get("kind").and_then(Value::as_str) {
        Some("leaf") => 1,
        Some("split") => node
            .get("children")
            .and_then(Value::as_array)
            .map(|children| children.iter().map(leaf_count).sum())
            .unwrap_or(0),
        _ => 0,
    }
}

fn clear_active(node: &mut Value) {
    match node.get("kind").and_then(Value::as_str) {
        Some("leaf") => {
            if let Some(object) = node.as_object_mut() {
                object.remove("active");
            }
        }
        Some("split") => {
            if let Some(children) = node.get_mut("children").and_then(Value::as_array_mut) {
                for child in children {
                    clear_active(child);
                }
            }
        }
        _ => {}
    }
}

fn has_active_leaf(node: &Value) -> bool {
    match node.get("kind").and_then(Value::as_str) {
        Some("leaf") => node.get("active").and_then(Value::as_bool) == Some(true),
        Some("split") => node
            .get("children")
            .and_then(Value::as_array)
            .map(|children| children.iter().any(has_active_leaf))
            .unwrap_or(false),
        _ => false,
    }
}

/// A leaf at a depth-first position.
fn leaf_at<'a>(node: &'a Value, target: usize, seen: &mut usize) -> Option<&'a Value> {
    match node.get("kind").and_then(Value::as_str) {
        Some("leaf") => {
            let here = *seen;
            *seen += 1;
            (here == target).then_some(node)
        }
        Some("split") => node
            .get("children")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .find_map(|child| leaf_at(child, target, seen)),
        _ => None,
    }
}

fn leaf_at_mut<'a>(node: &'a mut Value, target: usize, seen: &mut usize) -> Option<&'a mut Value> {
    match node.get("kind").and_then(Value::as_str) {
        Some("leaf") => {
            let here = *seen;
            *seen += 1;
            (here == target).then_some(node)
        }
        Some("split") => {
            let children = node.get_mut("children")?.as_array_mut()?;
            for child in children.iter_mut() {
                if let Some(found) = leaf_at_mut(child, target, seen) {
                    return Some(found);
                }
            }
            None
        }
        _ => None,
    }
}

fn first_leaf_mut(node: &mut Value) -> Option<&mut Value> {
    match node.get("kind").and_then(Value::as_str) {
        Some("leaf") => Some(node),
        Some("split") => {
            let children = node.get_mut("children")?.as_array_mut()?;
            children.iter_mut().find_map(first_leaf_mut)
        }
        _ => None,
    }
}

/// Replaces the leaf at `target` with a split holding it and a fresh sibling.
fn split_leaf(node: &mut Value, target: usize, seen: &mut usize, dir: &str) -> bool {
    match node.get("kind").and_then(Value::as_str) {
        Some("leaf") => {
            let here = *seen;
            *seen += 1;
            if here != target {
                return false;
            }
            let was_active = node.get("active").and_then(Value::as_bool) == Some(true);
            let mut left = std::mem::take(node);
            if let Some(object) = left.as_object_mut() {
                object.remove("active");
            }
            // The sibling gets the folder, not the shell: a split opens a new
            // one, exactly as the window would.
            let mut right = left.clone();
            if let Some(object) = right.as_object_mut() {
                object.remove("ptyId");
                object.remove("ptyInstance");
                object.remove("ptyAttachment");
            }
            if was_active {
                right["active"] = Value::Bool(true);
            }
            *node = json!({ "kind": "split", "dir": dir, "children": [left, right] });
            true
        }
        Some("split") => {
            let same_dir = node.get("dir").and_then(Value::as_str) == Some(dir);
            let Some(children) = node.get_mut("children").and_then(Value::as_array_mut) else {
                return false;
            };
            if same_dir {
                // Splitting a direct child the way its parent already runs adds
                // a sibling, as the window's `splitLeaf` does, so both trees
                // keep the same shape.
                let mut at = *seen;
                for index in 0..children.len() {
                    let kind = children[index].get("kind").and_then(Value::as_str);
                    if kind == Some("leaf") {
                        if at == target {
                            let was_active =
                                children[index].get("active").and_then(Value::as_bool) == Some(true);
                            let mut sibling = children[index].clone();
                            if let Some(object) = sibling.as_object_mut() {
                                object.remove("ptyId");
                                object.remove("ptyInstance");
                                object.remove("ptyAttachment");
                                object.remove("active");
                            }
                            if was_active {
                                if let Some(object) = children[index].as_object_mut() {
                                    object.remove("active");
                                }
                                sibling["active"] = Value::Bool(true);
                            }
                            children.insert(index + 1, sibling);
                            if let Some(object) = node.as_object_mut() {
                                object.remove("sizes");
                            }
                            *seen = at + 1;
                            return true;
                        }
                        at += 1;
                    } else {
                        at += leaf_count(&children[index]);
                    }
                }
            }
            let Some(children) = node.get_mut("children").and_then(Value::as_array_mut) else {
                return false;
            };
            for child in children.iter_mut() {
                if split_leaf(child, target, seen, dir) {
                    return true;
                }
            }
            false
        }
        _ => false,
    }
}

/// Removes the leaf at `target`, collapsing a split that is left with one
/// child and rescaling the surviving sizes.
fn remove_leaf(node: &mut Value, target: usize, seen: &mut usize) -> bool {
    if node.get("kind").and_then(Value::as_str) != Some("split") {
        return false;
    }
    let mut removed_at = None;
    {
        let Some(children) = node.get_mut("children").and_then(Value::as_array_mut) else {
            return false;
        };
        let mut found = None;
        for (index, child) in children.iter_mut().enumerate() {
            // Owned, so the recursive call can borrow the child mutably.
            let kind = child
                .get("kind")
                .and_then(Value::as_str)
                .map(str::to_string);
            match kind.as_deref() {
                Some("leaf") => {
                    let here = *seen;
                    *seen += 1;
                    if here == target {
                        found = Some(index);
                        break;
                    }
                }
                Some("split") if remove_leaf(child, target, seen) => return true,
                _ => {}
            }
        }
        if let Some(index) = found {
            children.remove(index);
            removed_at = Some(index);
        }
    }
    let Some(index) = removed_at else {
        return false;
    };
    // The survivor keeps the split's proportions, not the removed pane's.
    if let Some(sizes) = node.get_mut("sizes").and_then(Value::as_array_mut) {
        if index < sizes.len() {
            sizes.remove(index);
        }
        let total: f64 = sizes.iter().filter_map(Value::as_f64).sum();
        if total > 0.0 {
            for size in sizes.iter_mut() {
                if let Some(value) = size.as_f64() {
                    *size = json!((value * 100.0 / total * 10_000.0).round() / 10_000.0);
                }
            }
        }
        if sizes.is_empty() {
            if let Some(object) = node.as_object_mut() {
                object.remove("sizes");
            }
        }
    }
    let survivor = node
        .get("children")
        .and_then(Value::as_array)
        .filter(|children| children.len() == 1)
        .map(|children| children[0].clone());
    if let Some(only) = survivor {
        *node = only;
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn doc() -> Document {
        Document::parse(
            &serde_json::to_vec(&json!({
                "spaces": [
                    { "id": "s1", "name": "alpha", "root": "/tmp/a", "hostWindowLabel": "main" },
                    { "id": "s2", "name": "beta", "root": "/tmp/b" }
                ],
                "state:s1": {
                    "activeTabIndex": 0,
                    "futureKey": "kept",
                    "tabs": [
                        { "id": 5, "kind": "terminal", "futureField": 1,
                          "tree": { "kind": "leaf", "active": true, "cwd": "/tmp/a" } },
                        { "id": 6, "kind": "editor", "path": "/tmp/a/main.rs" },
                        { "id": 7, "kind": "terminal",
                          "tree": { "kind": "split", "dir": "row", "sizes": [70, 30], "children": [
                              { "kind": "leaf", "active": true, "cwd": "/tmp/a" },
                              { "kind": "leaf", "cwd": "/tmp/a" }
                          ] } }
                    ]
                },
                "state:s2": { "activeTabIndex": 0, "tabs": [] }
            }))
            .unwrap(),
        )
        .unwrap()
    }

    fn state(document: &Document, space: &str) -> Value {
        document.state_cloned(space).expect("the space's state")
    }

    fn tab_of(document: &Document, space: &str, tab_id: u64) -> Value {
        tabs_of(&state(document, space))
            .iter()
            .find(|tab| tab["id"].as_u64() == Some(tab_id))
            .cloned()
            .expect("the tab")
    }

    fn minting(next: u32) -> impl FnMut() -> u32 {
        let counter = std::cell::Cell::new(next);
        move || {
            let id = counter.get();
            counter.set(id + 1);
            id
        }
    }

    #[test]
    fn a_stale_base_rev_is_a_conflict_not_a_write() {
        assert_eq!(check_rev(None, 4), Ok(()));
        assert_eq!(check_rev(Some(4), 4), Ok(()));
        assert_eq!(
            check_rev(Some(3), 4),
            Err(ApplyError::Conflict { rev: 4 }),
            "the caller learns the version it lost to"
        );
    }

    #[test]
    fn an_open_gets_the_processes_id_and_lands_in_the_space() {
        let mut document = doc();
        let applied = apply(
            &mut document,
            "s1",
            TabOp::Open {
                tab: json!({
                    "kind": "terminal",
                    "id": 5,
                    "tree": { "kind": "leaf", "cwd": "/tmp/a" }
                }),
                activate: None,
            },
            &mut minting(1000),
        )
        .unwrap();
        assert_eq!(applied.tab_id, Some(1000), "an id another tab holds is not used");
        assert_eq!(applied.active_tab_index, 3, "a new tab becomes active");
        let tabs = tabs_of(&applied.state);
        assert_eq!(tabs.len(), 4);
        assert_eq!(tabs[3]["id"], 1000);
        assert_eq!(tabs[3]["tree"]["cwd"], "/tmp/a");
        assert_eq!(state(&document, "s1")["tabs"][3]["id"], 1000);
    }

    #[test]
    fn an_open_in_a_space_the_user_is_not_looking_at_stays_in_the_background() {
        let mut document = doc();
        apply(
            &mut document,
            "s1",
            TabOp::Open {
                tab: json!({ "kind": "editor", "path": "/tmp/a/lib.rs" }),
                activate: Some(false),
            },
            &mut minting(1000),
        )
        .unwrap();
        let after = state(&document, "s1");
        assert_eq!(after[ACTIVE_TAB_INDEX], 0);
        assert_eq!(tabs_of(&after).len(), 4);
    }

    #[test]
    fn an_open_is_refused_when_it_is_not_a_tab() {
        let mut document = doc();
        for tab in [
            json!({ "path": "/tmp/a" }),
            json!({ "kind": "hologram" }),
            json!({ "kind": "terminal" }),
            json!({ "kind": "terminal", "tree": { "kind": "split", "children": [] } }),
            json!({ "kind": "editor", "path": "/tmp/a", "local": "yes" }),
        ] {
            let before = state(&document, "s1");
            let error = apply(
                &mut document,
                "s1",
                TabOp::Open {
                    tab: tab.clone(),
                    activate: None,
                },
                &mut minting(1000),
            )
            .unwrap_err();
            assert!(
                matches!(error, ApplyError::Refused { .. }),
                "{tab} → {error}"
            );
            assert_eq!(state(&document, "s1"), before, "{tab} changed the space");
        }
    }

    #[test]
    fn a_close_drops_the_tab_and_keeps_a_neighbour_active() {
        let mut document = doc();
        // Active is tab 5 (index 0): closing index 0 activates the next one and
        // leaves the count short by one.
        apply(&mut document, "s1", TabOp::Close { tab_id: 5 }, &mut minting(1)).unwrap();
        let after = state(&document, "s1");
        let ids: Vec<u64> = tabs_of(&after)
            .iter()
            .map(|tab| tab["id"].as_u64().unwrap())
            .collect();
        assert_eq!(ids, vec![6, 7]);
        assert_eq!(after[ACTIVE_TAB_INDEX], 0);

        // Closing the active last tab moves the index back into the list.
        apply(&mut document, "s1", TabOp::Activate { tab_id: 7, leaf: None }, &mut minting(1)).unwrap();
        apply(&mut document, "s1", TabOp::Close { tab_id: 7 }, &mut minting(1)).unwrap();
        let after = state(&document, "s1");
        assert_eq!(after[ACTIVE_TAB_INDEX], 0);
        assert_eq!(tabs_of(&after).len(), 1);
    }

    #[test]
    fn a_close_of_another_spaces_tab_is_refused() {
        let mut document = doc();
        let error = apply(&mut document, "s2", TabOp::Close { tab_id: 5 }, &mut minting(1))
            .unwrap_err();
        assert!(matches!(error, ApplyError::Refused { .. }));
        assert_eq!(tabs_of(&state(&document, "s1")).len(), 3);
    }

    #[test]
    fn a_split_adds_a_pane_and_closing_it_collapses_again() {
        let mut document = doc();
        apply(
            &mut document,
            "s1",
            TabOp::Split {
                tab_id: 5,
                leaf: 0,
                dir: "col".into(),
            },
            &mut minting(1),
        )
        .unwrap();
        let tree = state(&document, "s1")["tabs"][0]["tree"].clone();
        assert_eq!(tree["kind"], "split");
        assert_eq!(tree["dir"], "col");
        assert_eq!(leaf_count(&tree), 2);
        // Both panes keep the folder; only the new one is active and only the
        // original one may still name a shell.
        assert_eq!(tree["children"][0]["cwd"], "/tmp/a");
        assert_eq!(tree["children"][1]["cwd"], "/tmp/a");
        assert_eq!(tree["children"][1]["active"], true);
        assert!(has_active_leaf(&tree));

        apply(
            &mut document,
            "s1",
            TabOp::ClosePane { tab_id: 5, leaf: 1 },
            &mut minting(1),
        )
        .unwrap();
        let tree = state(&document, "s1")["tabs"][0]["tree"].clone();
        assert_eq!(tree["kind"], "leaf", "one pane left is not a split");
        assert_eq!(tree["cwd"], "/tmp/a");
        assert!(has_active_leaf(&tree));
    }

    #[test]
    fn the_last_pane_is_the_tab_so_it_is_refused() {
        let mut document = doc();
        let error = apply(
            &mut document,
            "s1",
            TabOp::ClosePane { tab_id: 5, leaf: 0 },
            &mut minting(1),
        )
        .unwrap_err();
        assert!(matches!(error, ApplyError::Refused { .. }));
        // Out-of-range panes are refused too, never clamped.
        let error = apply(
            &mut document,
            "s1",
            TabOp::ClosePane { tab_id: 7, leaf: 9 },
            &mut minting(1),
        )
        .unwrap_err();
        assert!(matches!(error, ApplyError::Refused { .. }));
    }

    #[test]
    fn a_pane_that_goes_keeps_the_split_in_proportion() {
        let mut document = doc();
        // Tab 7 is 70/30; removing the second pane leaves a single leaf, so the
        // split collapses and its sizes go with it.
        apply(
            &mut document,
            "s1",
            TabOp::ClosePane { tab_id: 7, leaf: 1 },
            &mut minting(1),
        )
        .unwrap();
        let tab = tab_of(&document, "s1", 7);
        assert_eq!(tab["tree"]["kind"], "leaf");

        // A three-pane split that loses its middle child keeps the surviving
        // proportions and still adds up to 100.
        let mut document = Document::parse(
            &serde_json::to_vec(&json!({
                "spaces": [{ "id": "s1", "name": "alpha" }],
                "state:s1": { "activeTabIndex": 0, "tabs": [{ "id": 7, "kind": "terminal", "tree": {
                    "kind": "split", "dir": "row", "sizes": [40, 30, 30], "children": [
                        { "kind": "leaf", "active": true },
                        { "kind": "leaf" },
                        { "kind": "leaf" }
                    ]
                } }] }
            }))
            .unwrap(),
        )
        .unwrap();
        apply(
            &mut document,
            "s1",
            TabOp::ClosePane { tab_id: 7, leaf: 1 },
            &mut minting(1),
        )
        .unwrap();
        let tree = tab_of(&document, "s1", 7)["tree"].clone();
        let sizes: Vec<f64> = tree["sizes"]
            .as_array()
            .expect("sizes survive as a split")
            .iter()
            .filter_map(Value::as_f64)
            .collect();
        assert_eq!(sizes.len(), 2);
        let total: f64 = sizes.iter().sum();
        assert!((total - 100.0).abs() < 0.01, "{sizes:?} sums to {total}");
        assert!(
            (sizes[0] / sizes[1] - 40.0 / 30.0).abs() < 0.01,
            "{sizes:?} keeps the 4:3 share"
        );
    }

    #[test]
    fn a_rename_sets_and_clears_the_custom_title() {
        let mut document = doc();
        apply(
            &mut document,
            "s1",
            TabOp::Rename {
                tab_id: 5,
                title: Some("  build  ".into()),
            },
            &mut minting(1),
        )
        .unwrap();
        assert_eq!(state(&document, "s1")["tabs"][0]["customTitle"], "build");
        apply(
            &mut document,
            "s1",
            TabOp::Rename {
                tab_id: 5,
                title: Some("   ".into()),
            },
            &mut minting(1),
        )
        .unwrap();
        assert!(state(&document, "s1")["tabs"][0].get("customTitle").is_none());
        // An editor tab is named after its path; there is nothing to set.
        let error = apply(
            &mut document,
            "s1",
            TabOp::Rename {
                tab_id: 6,
                title: Some("x".into()),
            },
            &mut minting(1),
        )
        .unwrap_err();
        assert!(matches!(error, ApplyError::Refused { .. }));
    }

    #[test]
    fn a_reorder_takes_the_active_tab_with_it() {
        let mut document = doc();
        apply(
            &mut document,
            "s1",
            TabOp::Reorder { tab_id: 5, index: 2 },
            &mut minting(1),
        )
        .unwrap();
        let after = state(&document, "s1");
        let ids: Vec<u64> = tabs_of(&after)
            .iter()
            .map(|tab| tab["id"].as_u64().unwrap())
            .collect();
        assert_eq!(ids, vec![6, 7, 5]);
        assert_eq!(after[ACTIVE_TAB_INDEX], 2);

        // Moving another tab across the active one keeps the active tab.
        let mut document = doc();
        apply(
            &mut document,
            "s1",
            TabOp::Reorder { tab_id: 7, index: 0 },
            &mut minting(1),
        )
        .unwrap();
        let after = state(&document, "s1");
        let ids: Vec<u64> = tabs_of(&after)
            .iter()
            .map(|tab| tab["id"].as_u64().unwrap())
            .collect();
        assert_eq!(ids, vec![7, 5, 6]);
        assert_eq!(after[ACTIVE_TAB_INDEX], 1, "tab 5 is still active");
    }

    #[test]
    fn an_activate_names_the_tab_and_optionally_a_pane() {
        let mut document = doc();
        apply(
            &mut document,
            "s1",
            TabOp::Activate {
                tab_id: 7,
                leaf: Some(1),
            },
            &mut minting(1),
        )
        .unwrap();
        let after = state(&document, "s1");
        assert_eq!(after[ACTIVE_TAB_INDEX], 2);
        let tree = &after["tabs"][2]["tree"];
        assert_eq!(tree["children"][0].get("active"), None);
        assert_eq!(tree["children"][1]["active"], true);

        let error = apply(
            &mut document,
            "s1",
            TabOp::Activate {
                tab_id: 7,
                leaf: Some(5),
            },
            &mut minting(1),
        )
        .unwrap_err();
        assert!(matches!(error, ApplyError::Refused { .. }));
    }

    #[test]
    fn a_move_writes_both_spaces() {
        let mut document = doc();
        let applied = apply(
            &mut document,
            "s1",
            TabOp::MoveToSpace {
                tab_id: 6,
                to_space: "s2".into(),
                index: Some(0),
            },
            &mut minting(1),
        )
        .unwrap();
        assert_eq!(applied.touched, vec!["s1".to_string(), "s2".to_string()]);
        assert_eq!(tabs_of(&state(&document, "s2")).len(), 1);
        assert_eq!(state(&document, "s2")["tabs"][0]["id"], 6);
        assert_eq!(tabs_of(&state(&document, "s1")).len(), 2);

        // A move inside one space is a reorder, and a missing target is a
        // refusal that writes nothing.
        let before = state(&document, "s1");
        let error = apply(
            &mut document,
            "s1",
            TabOp::MoveToSpace {
                tab_id: 7,
                to_space: "nope".into(),
                index: None,
            },
            &mut minting(1),
        )
        .unwrap_err();
        assert!(matches!(error, ApplyError::Refused { .. }));
        assert_eq!(state(&document, "s1"), before);
    }

    #[test]
    fn an_unknown_space_is_refused() {
        let mut document = doc();
        let error = apply(
            &mut document,
            "nope",
            TabOp::Close { tab_id: 5 },
            &mut minting(1),
        )
        .unwrap_err();
        assert!(matches!(error, ApplyError::Refused { .. }));
    }

    #[test]
    fn a_change_keeps_the_keys_it_does_not_understand() {
        let mut document = doc();
        apply(
            &mut document,
            "s1",
            TabOp::Close { tab_id: 6 },
            &mut minting(1),
        )
        .unwrap();
        let after = state(&document, "s1");
        assert_eq!(after["futureKey"], "kept");
        assert_eq!(after["tabs"][0]["futureField"], 1);
    }

    #[test]
    fn a_space_that_never_wrote_a_state_starts_empty() {
        let mut document = Document::parse(
            &serde_json::to_vec(&json!({ "spaces": [{ "id": "s1", "name": "alpha" }] }))
                .unwrap(),
        )
        .unwrap();
        let applied = apply(
            &mut document,
            "s1",
            TabOp::Open {
                tab: json!({ "kind": "editor", "path": "/tmp/a" }),
                activate: None,
            },
            &mut minting(1000),
        )
        .unwrap();
        assert_eq!(applied.active_tab_index, 0);
        assert_eq!(tabs_of(&applied.state).len(), 1);
    }

    #[test]
    fn a_local_tab_stays_out_of_the_file() {
        let dir = std::env::temp_dir().join(format!(
            "terax-spaces-ops-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(super::super::STORE_FILE);
        let mut document = doc();
        apply(
            &mut document,
            "s1",
            TabOp::Open {
                tab: json!({
                    "kind": "git-diff",
                    "title": "main.rs",
                    "path": "/tmp/a/main.rs",
                    "repoRoot": "/tmp/a",
                    "mode": "unstaged",
                    "originalPath": null,
                    "preview": false,
                    "local": true
                }),
                activate: None,
            },
            &mut minting(1000),
        )
        .unwrap();
        // The monitor lists it; the file does not carry it, so a restart does
        // not reopen a stale diff.
        assert_eq!(tabs_of(&state(&document, "s1")).len(), 4);
        document.write_atomic(&path).unwrap();
        let written: Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let tabs = written["state:s1"]["tabs"].as_array().unwrap();
        assert_eq!(tabs.len(), 3);
        assert!(tabs.iter().all(|tab| tab["local"].is_null()));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_open_keeps_a_free_caller_id_and_mints_over_a_clash() {
        let mut document = doc();
        // A window's ids come from its own reserved block, so the id it already
        // rendered the tab under is the one the store keeps.
        let applied = apply(
            &mut document,
            "s1",
            TabOp::Open {
                tab: json!({ "kind": "editor", "id": 999, "path": "/tmp/a/x.rs" }),
                activate: Some(false),
            },
            &mut minting(1000),
        )
        .unwrap();
        assert_eq!(applied.tab_id, Some(999));
        // An id another tab holds is never reused.
        let applied = apply(
            &mut document,
            "s2",
            TabOp::Open {
                tab: json!({ "kind": "editor", "id": 5, "path": "/tmp/b/y.rs" }),
                activate: None,
            },
            &mut minting(1000),
        )
        .unwrap();
        assert_eq!(applied.tab_id, Some(1000));
        assert_eq!(tab_of(&document, "s1", 5)["kind"], "terminal");
    }

    #[test]
    fn a_set_leaf_records_the_shell_and_folder_of_one_pane() {
        let mut document = doc();
        apply(
            &mut document,
            "s1",
            TabOp::SetLeaf {
                tab_id: 7,
                leaf: 1,
                pty_id: Some(42),
                pty_instance: Some("inst-1".into()),
                cwd: Some("/tmp/a/src".into()),
            },
            &mut minting(1),
        )
        .unwrap();
        let tree = tab_of(&document, "s1", 7)["tree"].clone();
        assert_eq!(tree["children"][1]["ptyId"], 42);
        assert_eq!(tree["children"][1]["ptyInstance"], "inst-1");
        assert_eq!(tree["children"][1]["cwd"], "/tmp/a/src");
        assert!(tree["children"][0]["ptyId"].is_null(), "the other pane is untouched");

        // Only the fields given change.
        apply(
            &mut document,
            "s1",
            TabOp::SetLeaf {
                tab_id: 7,
                leaf: 1,
                pty_id: None,
                pty_instance: None,
                cwd: Some("/tmp".into()),
            },
            &mut minting(1),
        )
        .unwrap();
        let tree = tab_of(&document, "s1", 7)["tree"].clone();
        assert_eq!(tree["children"][1]["ptyId"], 42);
        assert_eq!(tree["children"][1]["cwd"], "/tmp");
    }

    #[test]
    fn a_set_leaf_that_names_nothing_real_is_refused() {
        let mut document = doc();
        let before = state(&document, "s1");
        for op in [
            TabOp::SetLeaf { tab_id: 7, leaf: 2, pty_id: Some(1), pty_instance: None, cwd: None },
            TabOp::SetLeaf { tab_id: 6, leaf: 0, pty_id: Some(1), pty_instance: None, cwd: None },
            TabOp::SetLeaf { tab_id: 5, leaf: 0, pty_id: None, pty_instance: None, cwd: None },
        ] {
            let error = apply(&mut document, "s1", op.clone(), &mut minting(1)).unwrap_err();
            assert!(matches!(error, ApplyError::Refused { .. }), "{op:?}");
        }
        assert_eq!(state(&document, "s1"), before);
    }

    #[test]
    fn a_leaf_keeps_the_agent_session_a_hook_reported() {
        let mut document = doc();
        apply(
            &mut document,
            "s1",
            TabOp::SetLeafSession {
                tab_id: 7,
                leaf: 1,
                session: Some(LeafSession {
                    agent: "claude".into(),
                    session_id: "0b98c1a4-7e0e".into(),
                }),
            },
            &mut minting(1),
        )
        .unwrap();
        let tree = tab_of(&document, "s1", 7)["tree"].clone();
        assert_eq!(tree["children"][1]["session"]["agent"], "claude");
        assert_eq!(tree["children"][1]["session"]["sessionId"], "0b98c1a4-7e0e");
        assert!(
            tree["children"][0].get("session").is_none(),
            "the session is recorded on one pane only"
        );

        // Clearing removes the field instead of leaving a null behind.
        apply(
            &mut document,
            "s1",
            TabOp::SetLeafSession {
                tab_id: 7,
                leaf: 1,
                session: None,
            },
            &mut minting(1),
        )
        .unwrap();
        let tree = tab_of(&document, "s1", 7)["tree"].clone();
        assert!(tree["children"][1].get("session").is_none());
    }

    #[test]
    fn the_same_session_is_not_written_twice() {
        let mut document = doc();
        let session = LeafSession {
            agent: "claude".into(),
            session_id: "0b98c1a4-7e0e".into(),
        };
        // A hook repeats its session on every tool call; the second report must
        // be answered without a write, so no window reloads.
        assert!(
            !session_is_already(&state(&document, "s1"), 7, 1, Some(session.clone())),
            "the pane names no session yet"
        );
        apply(
            &mut document,
            "s1",
            TabOp::SetLeafSession {
                tab_id: 7,
                leaf: 1,
                session: Some(session.clone()),
            },
            &mut minting(1),
        )
        .unwrap();
        let s1 = state(&document, "s1");
        assert!(session_is_already(&s1, 7, 1, Some(session.clone())));
        // A different id, or a clear, is a change.
        let other = LeafSession {
            agent: "claude".into(),
            session_id: "9f00aa11-2b3c".into(),
        };
        assert!(!session_is_already(&s1, 7, 1, Some(other)));
        assert!(!session_is_already(&s1, 7, 1, None));
        assert!(
            session_is_already(&s1, 7, 0, None),
            "a pane that never had a session has nothing to clear"
        );
        apply(
            &mut document,
            "s1",
            TabOp::SetLeafSession {
                tab_id: 7,
                leaf: 1,
                session: None,
            },
            &mut minting(1),
        )
        .unwrap();
        let after = state(&document, "s1");
        assert!(
            session_is_already(&after, 7, 1, None),
            "clearing an already clear pane writes nothing"
        );
        assert!(
            session_is_already(&after, 7, 0, None),
            "and the pane that never had one stays alone"
        );
        // An unknown agent is a refusal, never "already there".
        assert!(!session_is_already(
            &s1,
            7,
            1,
            Some(LeafSession {
                agent: "not-an-agent".into(),
                session_id: "abc".into(),
            })
        ));
    }

    #[test]
    fn an_unknown_agent_or_a_session_id_a_shell_would_quote_is_refused() {
        let mut document = doc();
        let before = state(&document, "s1");
        for session in [
            LeafSession {
                agent: "not-an-agent".into(),
                session_id: "abc".into(),
            },
            LeafSession {
                agent: "claude".into(),
                session_id: "id; rm -rf ~".into(),
            },
        ] {
            let error = apply(
                &mut document,
                "s1",
                TabOp::SetLeafSession {
                    tab_id: 7,
                    leaf: 1,
                    session: Some(session),
                },
                &mut minting(1),
            )
            .unwrap_err();
            assert!(matches!(error, ApplyError::Refused { .. }));
        }
        assert_eq!(state(&document, "s1"), before);
    }

    #[test]
    fn a_shell_is_found_by_its_id_only_in_its_own_run() {
        let mut document = doc();
        apply(
            &mut document,
            "s1",
            TabOp::SetLeaf {
                tab_id: 7,
                leaf: 1,
                pty_id: Some(42),
                pty_instance: Some("inst-1".into()),
                cwd: None,
            },
            &mut minting(1),
        )
        .unwrap();
        let s1 = state(&document, "s1");
        assert_eq!(find_leaf_of_pty(&s1, 42, "inst-1"), Some((7, 1)));
        assert_eq!(find_leaf_of_pty(&s1, 42, "inst-2"), None);
        assert_eq!(find_leaf_of_pty(&s1, 43, "inst-1"), None);
    }

    #[test]
    fn a_patch_changes_only_the_fields_a_view_may_change() {
        let mut document = doc();
        let mut fields = Map::new();
        fields.insert("path".into(), json!("/tmp/a/lib.rs"));
        fields.insert("preview".into(), json!(true));
        fields.insert("local".into(), json!(true));
        apply(&mut document, "s1", TabOp::Patch { tab_id: 6, fields }, &mut minting(1)).unwrap();
        let tab = tab_of(&document, "s1", 6);
        assert_eq!(tab["path"], "/tmp/a/lib.rs");
        assert_eq!(tab["preview"], true);
        assert_eq!(tab["local"], true);

        // A markdown preview becomes an editor and back; nothing else does.
        let mut fields = Map::new();
        fields.insert("kind".into(), json!("markdown"));
        apply(&mut document, "s1", TabOp::Patch { tab_id: 6, fields }, &mut minting(1)).unwrap();
        assert_eq!(tab_of(&document, "s1", 6)["kind"], "markdown");

        let before = state(&document, "s1");
        for (tab_id, key, value) in [
            (6, "kind", json!("terminal")),
            (5, "kind", json!("editor")),
            (6, "id", json!(1)),
            (6, "tree", json!({ "kind": "leaf" })),
            (6, "path", json!(3)),
            (6, "local", json!("yes")),
            (9, "path", json!("/tmp")),
        ] {
            let mut fields = Map::new();
            fields.insert(key.into(), value.clone());
            let error = apply(&mut document, "s1", TabOp::Patch { tab_id, fields }, &mut minting(1))
                .unwrap_err();
            assert!(matches!(error, ApplyError::Refused { .. }), "{tab_id} {key}={value}");
        }
        let error = apply(
            &mut document,
            "s1",
            TabOp::Patch { tab_id: 6, fields: Map::new() },
            &mut minting(1),
        )
        .unwrap_err();
        assert!(matches!(error, ApplyError::Refused { .. }), "an empty patch says nothing");
        assert_eq!(state(&document, "s1"), before);
    }

    #[test]
    fn an_ai_diff_is_accepted_only_as_a_local_tab() {
        let mut document = doc();
        let diff = json!({ "kind": "ai-diff", "title": "x (AI diff)", "path": "/tmp/a/x" });
        let error = apply(
            &mut document,
            "s1",
            TabOp::Open { tab: diff.clone(), activate: None },
            &mut minting(1000),
        )
        .unwrap_err();
        assert!(matches!(error, ApplyError::Refused { .. }), "its content lives in the window");

        let mut local = diff;
        local["local"] = json!(true);
        let applied = apply(
            &mut document,
            "s1",
            TabOp::Open { tab: local, activate: None },
            &mut minting(1000),
        )
        .unwrap();
        let id = applied.tab_id.unwrap();
        let mut fields = Map::new();
        fields.insert("local".into(), json!(false));
        let error = apply(
            &mut document,
            "s1",
            TabOp::Patch { tab_id: id, fields },
            &mut minting(1),
        )
        .unwrap_err();
        assert!(matches!(error, ApplyError::Refused { .. }));
    }

    #[test]
    fn a_second_split_the_same_way_adds_a_sibling_like_the_window_does() {
        let mut document = doc();
        // Tab 7 is a row of two; splitting its first pane in a row again gives
        // a row of three, not a row inside a row, which is the tree the window
        // builds (`splitLeaf` in panes.ts).
        apply(
            &mut document,
            "s1",
            TabOp::Split { tab_id: 7, leaf: 0, dir: "row".into() },
            &mut minting(1),
        )
        .unwrap();
        let tree = tab_of(&document, "s1", 7)["tree"].clone();
        assert_eq!(tree["kind"], "split");
        let children = tree["children"].as_array().unwrap();
        assert_eq!(children.len(), 3);
        assert!(children.iter().all(|child| child["kind"] == "leaf"));
        assert!(tree["sizes"].is_null(), "an added sibling makes the row even");
        assert!(children[0]["active"].is_null());
        assert_eq!(children[1]["active"], true, "the new pane takes the focus");

        // The other way still nests.
        apply(
            &mut document,
            "s1",
            TabOp::Split { tab_id: 7, leaf: 0, dir: "col".into() },
            &mut minting(1),
        )
        .unwrap();
        let tree = tab_of(&document, "s1", 7)["tree"].clone();
        assert_eq!(tree["children"][0]["kind"], "split");
        assert_eq!(tree["children"][0]["dir"], "col");
        assert_eq!(leaf_count(&tree), 4);
    }

    // Replacement tests for `useSpacePersistence` (2c.3): the layout reaches
    // the store with the op, not after a window's debounce.

    fn write_and_read(document: &Document, name: &str) -> Value {
        let dir = std::env::temp_dir().join(format!(
            "terax-spaces-{name}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(super::super::STORE_FILE);
        document.write_atomic(&path).unwrap();
        let written = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        written
    }

    #[test]
    fn a_mutation_is_on_disk_when_the_command_returns() {
        let mut document = doc();
        let applied = apply(
            &mut document,
            "s1",
            TabOp::Open {
                tab: json!({ "kind": "terminal", "id": 400, "tree": { "kind": "leaf", "cwd": "/tmp/a" } }),
                activate: None,
            },
            &mut minting(1000),
        )
        .unwrap();
        // The answer is the stored state, and the next write carries it: no
        // window has to save anything for it to be kept.
        assert_eq!(applied.state, state(&document, "s1"));
        let written = write_and_read(&document, "on-disk");
        let ids: Vec<u64> = written["state:s1"]["tabs"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|tab| tab["id"].as_u64())
            .collect();
        assert_eq!(ids, vec![5, 6, 7, 400]);
    }

    #[test]
    fn a_window_that_never_flushes_loses_nothing() {
        let mut document = doc();
        // What a window sends while it lives: the tab, then its shell once it
        // starts. It dies without ever saving a layout.
        apply(
            &mut document,
            "s1",
            TabOp::Open {
                tab: json!({ "kind": "terminal", "id": 400, "tree": { "kind": "leaf", "cwd": "/tmp/a" } }),
                activate: None,
            },
            &mut minting(1000),
        )
        .unwrap();
        apply(
            &mut document,
            "s1",
            TabOp::SetLeaf {
                tab_id: 400,
                leaf: 0,
                pty_id: Some(77),
                pty_instance: Some("inst".into()),
                cwd: Some("/tmp/a/src".into()),
            },
            &mut minting(1),
        )
        .unwrap();
        let written = write_and_read(&document, "never-flushes");
        let tab = written["state:s1"]["tabs"]
            .as_array()
            .unwrap()
            .iter()
            .find(|tab| tab["id"] == 400)
            .cloned()
            .expect("the tab survives its window");
        assert_eq!(tab["tree"]["ptyId"], 77);
        assert_eq!(tab["tree"]["cwd"], "/tmp/a/src");
        assert_eq!(written["state:s1"][ACTIVE_TAB_INDEX], 3);
    }

    #[test]
    fn a_mutation_on_a_deleted_space_is_refused() {
        let mut document = doc();
        document.set_spaces(vec![json!({ "id": "s2", "name": "beta" })]);
        document.remove_state("s1");
        let error = apply(&mut document, "s1", TabOp::Close { tab_id: 5 }, &mut minting(1))
            .unwrap_err();
        assert!(matches!(error, ApplyError::Refused { .. }));
        assert!(document.state_cloned("s1").is_none(), "nothing brings it back");
    }
}
