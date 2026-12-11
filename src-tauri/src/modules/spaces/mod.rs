//! The process owns `terax-spaces.json`.
//!
//! Every window's tab layout, the space list and the active ids live here, so
//! no window is the only keeper of a space's layout. The frontend reads and
//! writes through the commands in this module; nothing else opens the file.
//!
//! The on-disk shape is the one `@tauri-apps/plugin-store` wrote: a flat JSON
//! object with `spaces`, `activeId`, `activeIdByWindow` and one `state:<id>`
//! key per space. Unknown keys are kept, so a downgrade still reads it. Writes
//! are debounced and atomic (temp file + rename), and every write announces
//! `spaces:changed { spaceId, rev }`.

pub mod ops;

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ops::{Applied, ApplyError, TabOp};
use serde::Serialize;
use serde_json::{Map, Value};
use tauri::{Emitter, Manager};

pub const STORE_FILE: &str = "terax-spaces.json";
const SPACES_KEY: &str = "spaces";
const ACTIVE_KEY: &str = "activeId";
const ACTIVE_BY_WINDOW_KEY: &str = "activeIdByWindow";
const STATE_PREFIX: &str = "state:";
const VERSION_KEY: &str = "version";
const VERSION: u64 = 1;
/// How long writes are collected before they reach the disk.
const WRITE_DEBOUNCE: Duration = Duration::from_millis(300);

fn state_key(space_id: &str) -> String {
    format!("{STATE_PREFIX}{space_id}")
}

fn dirty_key(key: &str) -> String {
    key.strip_prefix(STATE_PREFIX).unwrap_or(key).to_string()
}

/// The store's document: the whole JSON object, so a key this module does not
/// know survives a round trip.
#[derive(Debug, Default)]
pub struct Document(Map<String, Value>);

impl Document {
    /// Reads a file, or an empty document when there is none.
    pub fn read(path: &Path) -> Result<Self, String> {
        let bytes = match fs::read(path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(Self::default());
            }
            Err(error) => return Err(error.to_string()),
        };
        Self::parse(&bytes)
    }

    pub fn parse(bytes: &[u8]) -> Result<Self, String> {
        let value: Value = serde_json::from_slice(bytes)
            .map_err(|error| format!("{STORE_FILE} is not valid JSON: {error}"))?;
        match value {
            Value::Object(map) => {
                if !matches!(map.get(SPACES_KEY), None | Some(Value::Array(_))) {
                    return Err(format!("{STORE_FILE}: `{SPACES_KEY}` is not a list"));
                }
                Ok(Self(map))
            }
            _ => Err(format!("{STORE_FILE}: the top level is not an object")),
        }
    }

    fn spaces(&self) -> Vec<Value> {
        match self.0.get(SPACES_KEY) {
            Some(Value::Array(spaces)) => spaces.clone(),
            _ => Vec::new(),
        }
    }

    fn states(&self) -> BTreeMap<String, Value> {
        self.0
            .iter()
            .filter_map(|(key, value)| {
                key.strip_prefix(STATE_PREFIX)
                    .map(|id| (id.to_string(), value.clone()))
            })
            .collect()
    }

    fn active_id(&self) -> Value {
        self.0.get(ACTIVE_KEY).cloned().unwrap_or(Value::Null)
    }

    fn active_by_window(&self) -> Map<String, Value> {
        match self.0.get(ACTIVE_BY_WINDOW_KEY) {
            Some(Value::Object(map)) => map.clone(),
            _ => Map::new(),
        }
    }

    /// What a window loads at boot.
    pub fn loaded(&self) -> LoadedSpaces {
        LoadedSpaces {
            spaces: self.spaces(),
            active_id: self.active_id(),
            active_id_by_window: self.active_by_window(),
            states: self.states(),
            // Versions live in the store, not in the file.
            revs: BTreeMap::new(),
        }
    }

    /// The version is added on the first write, so an unchanged file keeps the
    /// exact shape the plugin-store wrote.
    fn stamp(&mut self) {
        if !self.0.contains_key(VERSION_KEY) {
            self.0
                .insert(VERSION_KEY.into(), Value::from(VERSION));
        }
    }

    pub fn set_spaces(&mut self, mut spaces: Vec<Value>) -> BTreeSet<String> {
        let mut dirty = BTreeSet::new();
        let stored: HashMap<String, Option<String>> = self
            .spaces()
            .iter()
            .filter_map(|space| {
                let id = space.get("id").and_then(Value::as_str)?;
                Some((id.to_string(), view_field(space).map(str::to_string)))
            })
            .collect();
        for space in &mut spaces {
            let Some(id) = space.get("id").and_then(Value::as_str).map(str::to_string) else {
                continue;
            };
            // Where a space is shown is decided by `set_view` alone: a window's
            // copy of the list may predate the last move. A new space keeps the
            // view it was created with, under both names.
            let view = match stored.get(&id) {
                Some(view) => view.clone(),
                None => view_field(space).map(str::to_string),
            };
            if let Some(object) = space.as_object_mut() {
                write_view(object, view.as_deref().unwrap_or(MAIN_VIEW));
            }
            dirty.insert(id);
        }
        self.0.insert(SPACES_KEY.into(), Value::Array(spaces));
        dirty
    }

    pub fn set_active(&mut self, id: Option<&str>) {
        self.0.insert(
            ACTIVE_KEY.into(),
            id.map(Value::from).unwrap_or(Value::Null),
        );
    }

    pub fn set_active_for_window(&mut self, window: &str, id: Option<&str>) {
        let mut map = self.active_by_window();
        map.insert(
            window.to_string(),
            id.map(Value::from).unwrap_or(Value::Null),
        );
        self.0
            .insert(ACTIVE_BY_WINDOW_KEY.into(), Value::Object(map));
    }

    pub fn set_state(&mut self, space_id: &str, state: Value) {
        self.0.insert(state_key(space_id), state);
    }

    pub(crate) fn state_cloned(&self, space_id: &str) -> Option<Value> {
        self.0.get(&state_key(space_id)).cloned()
    }

    pub(crate) fn state_mut(&mut self, space_id: &str) -> Option<&mut Value> {
        self.0.get_mut(&state_key(space_id))
    }

    /// Whether any space already holds this tab id. Tab ids are process-wide,
    /// so a clash means an id persisted by an older process.
    pub(crate) fn has_tab_id(&self, tab_id: u32) -> bool {
        self.states().values().any(|state| {
            state
                .get("tabs")
                .and_then(Value::as_array)
                .is_some_and(|tabs| {
                    tabs.iter().any(|tab| {
                        tab.get("id").and_then(Value::as_u64) == Some(u64::from(tab_id))
                    })
                })
        })
    }

    /// Where a shell of run `instance` sits: the space, its tab and the leaf's
    /// depth-first position. The hook path knows the shell, not where its leaf
    /// is, so the store finds it.
    pub(crate) fn locate_pty(&self, pty_id: u32, instance: &str) -> Option<(String, u32, usize)> {
        self.states().into_iter().find_map(|(id, state)| {
            let (tab_id, leaf) = ops::find_leaf_of_pty(&state, pty_id, instance)?;
            Some((id, tab_id, leaf))
        })
    }

    pub(crate) fn has_space(&self, space_id: &str) -> bool {
        self.spaces()
            .iter()
            .any(|space| space.get("id").and_then(Value::as_str) == Some(space_id))
    }

    /// The window the registry says shows a space; main when it names none.
    fn window_of(&self, space_id: &str) -> String {
        self.spaces()
            .iter()
            .find(|space| space.get("id").and_then(Value::as_str) == Some(space_id))
            .and_then(view_field)
            .unwrap_or(MAIN_VIEW)
            .to_string()
    }

    /// Shows a space in `label` from now on. Only the pointer changes: the
    /// tab list stays where it is. False for an unknown space.
    pub fn set_view(&mut self, space_id: &str, label: &str) -> bool {
        let Some(Value::Array(spaces)) = self.0.get_mut(SPACES_KEY) else {
            return false;
        };
        let Some(object) = spaces
            .iter_mut()
            .find(|space| space.get("id").and_then(Value::as_str) == Some(space_id))
            .and_then(Value::as_object_mut)
        else {
            return false;
        };
        write_view(object, label);
        true
    }

    /// Every space `label` showed goes back to main (the window is gone).
    pub fn reset_views_of(&mut self, label: &str) -> Vec<String> {
        let ids: Vec<String> = self
            .spaces()
            .iter()
            .filter(|space| view_field(space) == Some(label))
            .filter_map(|space| space.get("id").and_then(Value::as_str).map(str::to_string))
            .collect();
        for id in &ids {
            self.set_view(id, MAIN_VIEW);
        }
        ids
    }

    /// Every space goes back to main: at load no other window exists yet,
    /// and a view naming one from an earlier run would show nowhere.
    pub fn reset_all_views(&mut self) {
        let ids: Vec<String> = self
            .spaces()
            .iter()
            .filter_map(|space| space.get("id").and_then(Value::as_str).map(str::to_string))
            .collect();
        for id in &ids {
            self.set_view(id, MAIN_VIEW);
        }
    }

    /// Gives every stored tab a fresh process id, once, at load. Ids saved by
    /// an older process lie inside the blocks this one hands to windows, and a
    /// window keeps a stored tab's id when it hydrates it, so an old id could
    /// collide with one the window mints. Layouts saved before ids existed get
    /// one the same way.
    pub fn renumber_tab_ids(&mut self, mut mint: impl FnMut() -> u32) {
        for (space_id, mut state) in self.states() {
            let Some(tabs) = state.get_mut("tabs").and_then(Value::as_array_mut) else {
                continue;
            };
            if tabs.is_empty() {
                continue;
            }
            for tab in tabs.iter_mut() {
                if tab.is_object() {
                    tab["id"] = Value::from(mint());
                }
            }
            self.0.insert(state_key(&space_id), state);
        }
    }

    /// Removes a tab the monitor closed, wherever it lives, and names the
    /// shells that go with it. Tab ids are process-wide now, so no window is
    /// needed to find it.
    pub fn remove_tab(&mut self, tab_id: u32) -> Option<RemovedTab> {
        for (space_id, mut state) in self.states() {
            let Some(tabs) = state.get_mut("tabs").and_then(Value::as_array_mut) else {
                continue;
            };
            let Some(index) = tabs
                .iter()
                .position(|tab| tab.get("id").and_then(Value::as_u64) == Some(u64::from(tab_id)))
            else {
                continue;
            };
            let tab = tabs.remove(index);
            let pty_ids = tab_pty_ids(&tab);
            // Keep the active index inside the list the window will read.
            let remaining = tabs.len();
            if let Some(active) = state.get("activeTabIndex").and_then(Value::as_u64) {
                if active as usize >= remaining {
                    state["activeTabIndex"] = Value::from(remaining.saturating_sub(1));
                }
            }
            let window = self.window_of(&space_id);
            self.0.insert(state_key(&space_id), state);
            return Some(RemovedTab {
                space_id,
                window,
                pty_ids,
            });
        }
        None
    }

    /// Adds a terminal tab the monitor asked for. The id is minted here, so it
    /// is the one the window renders and the one the monitor keeps naming.
    pub fn add_terminal_tab(
        &mut self,
        space_id: &str,
        tab_id: u32,
        cwd: Option<&str>,
        blocks: bool,
    ) -> bool {
        if !self.has_space(space_id) {
            return false;
        }
        let mut state = self.0.get(&state_key(space_id)).cloned().unwrap_or_else(|| {
            serde_json::json!({ "tabs": [], "activeTabIndex": 0 })
        });
        if !state.get("tabs").is_some_and(Value::is_array) {
            state["tabs"] = Value::Array(Vec::new());
        }
        let tabs = state
            .get_mut("tabs")
            .and_then(Value::as_array_mut)
            .expect("just made an array");
        let mut leaf = serde_json::json!({ "kind": "leaf", "active": true });
        if let Some(cwd) = cwd.filter(|cwd| !cwd.is_empty()) {
            leaf["cwd"] = Value::from(cwd);
        }
        let mut tab = serde_json::json!({
            "id": tab_id,
            "kind": "terminal",
            "tree": leaf,
        });
        if blocks {
            tab["blocks"] = Value::Bool(true);
        }
        tabs.push(tab);
        self.0.insert(state_key(space_id), state);
        true
    }

    pub fn remove_state(&mut self, space_id: &str) -> Option<Value> {
        self.0.remove(&state_key(space_id))
    }

    /// Writes through a temp file in the same directory and renames it, so a
    /// crash mid-write never leaves a half-written layout.
    pub fn write_atomic(&self, path: &Path) -> Result<(), String> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let tmp = path.with_extension("json.tmp");
        let body = serde_json::to_vec_pretty(&Value::Object(persisted(&self.0)))
            .map_err(|error| error.to_string())?;
        fs::write(&tmp, body).map_err(|error| error.to_string())?;
        fs::rename(&tmp, path).map_err(|error| error.to_string())
    }
}

/// The document as the file holds it: window-local tabs stay in the process,
/// because a restart has no reason to reopen a dirty buffer or a stale diff.
fn persisted(doc: &Map<String, Value>) -> Map<String, Value> {
    let mut map = doc.clone();
    for (key, value) in map.iter_mut() {
        if !key.starts_with(STATE_PREFIX) {
            continue;
        }
        if let Some(tabs) = value.get_mut("tabs").and_then(Value::as_array_mut) {
            tabs.retain(|tab| tab.get("local").and_then(Value::as_bool) != Some(true));
        }
    }
    map
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedSpaces {
    pub spaces: Vec<Value>,
    pub active_id: Value,
    pub active_id_by_window: Map<String, Value>,
    pub states: BTreeMap<String, Value>,
    /// Each space's version, for a caller that sends it back as `baseRev`.
    pub revs: BTreeMap<String, u64>,
}

struct Inner {
    path: PathBuf,
    doc: Mutex<Document>,
    dirty: Mutex<BTreeSet<String>>,
    /// One version per space, bumped by every write and never persisted: a
    /// restart starts every space at 0 and callers read the version on load.
    revs: Mutex<HashMap<String, u64>>,
    /// Serializes check-base-rev-and-write, so two views cannot both apply to
    /// the same version.
    apply_gate: Mutex<()>,
    app: tauri::AppHandle,
    notify: Mutex<Option<Sender<()>>>,
}

impl Inner {
    fn rev_of(&self, space_id: &str) -> u64 {
        *self.revs.lock().unwrap().get(space_id).unwrap_or(&0)
    }

    fn bump_rev(&self, space_id: &str) -> u64 {
        let mut revs = self.revs.lock().unwrap();
        let rev = revs.entry(space_id.to_string()).or_insert(0);
        *rev += 1;
        *rev
    }

    fn all_revs(&self) -> BTreeMap<String, u64> {
        self.revs
            .lock()
            .unwrap()
            .iter()
            .map(|(id, rev)| (id.clone(), *rev))
            .collect()
    }
}

/// Managed state. Cheap to clone; the document and the writer are shared.
#[derive(Clone)]
pub struct SpacesStore {
    inner: Arc<Inner>,
}

impl SpacesStore {
    /// Loads the file (moving a corrupt one aside) and starts the debounced
    /// writer. Called once, at setup.
    pub fn load(app: &tauri::AppHandle, path: PathBuf) -> Self {
        let (mut doc, moved) = load_or_move_aside(&path);
        doc.renumber_tab_ids(next_tab_id);
        doc.reset_all_views();
        if let Some(destination) = moved {
            log::warn!(
                "{STORE_FILE} could not be read; kept it as {}",
                destination.display()
            );
        }
        let (sender, receiver) = channel::<()>();
        let inner = Arc::new(Inner {
            path,
            doc: Mutex::new(doc),
            dirty: Mutex::new(BTreeSet::new()),
            revs: Mutex::new(HashMap::new()),
            apply_gate: Mutex::new(()),
            app: app.clone(),
            notify: Mutex::new(Some(sender)),
        });
        let writer = inner.clone();
        // A plain thread: writing is blocking and must not hold an async worker.
        std::thread::Builder::new()
            .name("terax-spaces-writer".into())
            .spawn(move || {
                loop {
                    let woke = match receiver.recv_timeout(WRITE_DEBOUNCE) {
                        Ok(()) => true,
                        Err(RecvTimeoutError::Timeout) => false,
                        // Every store clone is gone: nothing left to write.
                        Err(RecvTimeoutError::Disconnected) => {
                            flush(&writer);
                            return;
                        }
                    };
                    let _ = woke;
                    flush(&writer);
                }
            })
            .expect("spawn spaces writer");
        Self { inner }
    }

    pub fn load_data(&self) -> LoadedSpaces {
        let mut loaded = self.inner.doc.lock().unwrap().loaded();
        loaded.revs = self.inner.all_revs();
        loaded
    }

    /// Writes anything still inside the debounce window, at app exit.
    pub fn flush_now(&self) {
        flush(&self.inner);
    }

    /// Rewrites the whole space list; every space in it is announced.
    pub fn save_meta(&self, spaces: Vec<Value>) {
        let dirty = {
            let mut doc = self.inner.doc.lock().unwrap();
            let dirty = doc.set_spaces(spaces);
            doc.stamp();
            dirty
        };
        for space_id in &dirty {
            self.inner.bump_rev(dirty_key(space_id).as_str());
        }
        self.touch(dirty);
    }

    /// Shows a space in `label`; announced like a space-list change.
    pub fn set_view(&self, space_id: &str, label: &str) -> bool {
        let changed = {
            let mut doc = self.inner.doc.lock().unwrap();
            let changed = doc.window_of(space_id) != label && doc.set_view(space_id, label);
            doc.stamp();
            changed
        };
        if changed {
            self.inner.bump_rev(dirty_key(space_id).as_str());
            self.touch(BTreeSet::from([space_id.to_string()]));
        }
        changed
    }

    /// The window `label` is gone: main shows its spaces from now on.
    pub fn reset_views_of(&self, label: &str) -> Vec<String> {
        let ids = self.inner.doc.lock().unwrap().reset_views_of(label);
        for space_id in &ids {
            self.inner.bump_rev(dirty_key(space_id).as_str());
        }
        if !ids.is_empty() {
            self.touch(ids.iter().cloned().collect());
        }
        ids
    }

    pub fn view_of(&self, space_id: &str) -> String {
        self.inner.doc.lock().unwrap().window_of(space_id)
    }

    pub fn save_active(&self, id: Option<&str>, window: Option<&str>) {
        {
            let mut doc = self.inner.doc.lock().unwrap();
            match window {
                Some(window) => doc.set_active_for_window(window, id),
                None => doc.set_active(id),
            }
            doc.stamp();
        }
        self.touch(BTreeSet::from([ACTIVE_KEY.to_string()]));
    }

    pub fn save_tabs(&self, space_id: &str, state: Value) {
        {
            let mut doc = self.inner.doc.lock().unwrap();
            doc.set_state(space_id, state);
            doc.stamp();
        }
        self.inner.bump_rev(space_id);
        self.touch(BTreeSet::from([space_id.to_string()]));
    }

    /// Drops a deleted space's layout and returns it.
    pub fn delete_tabs(&self, space_id: &str) -> Option<Value> {
        let removed = {
            let mut doc = self.inner.doc.lock().unwrap();
            let removed = doc.remove_state(space_id);
            doc.stamp();
            removed
        };
        self.inner.bump_rev(space_id);
        self.touch(BTreeSet::from([space_id.to_string()]));
        removed
    }

    /// Applies one tab mutation. The base rev is checked and the write made
    /// under one gate, so two views cannot both succeed on the same version.
    pub fn apply(
        &self,
        space_id: &str,
        base_rev: Option<u64>,
        op: TabOp,
    ) -> Result<Applied, ApplyError> {
        let _gate = self.inner.apply_gate.lock().unwrap();
        let current = self.inner.rev_of(space_id);
        ops::check_rev(base_rev, current)?;
        let mut applied = {
            let mut doc = self.inner.doc.lock().unwrap();
            let applied = ops::apply(&mut doc, space_id, op, &mut next_tab_id)?;
            doc.stamp();
            applied
        };
        for id in &applied.touched {
            self.inner.bump_rev(id);
        }
        applied.rev = self.inner.rev_of(space_id);
        self.touch(applied.touched.iter().cloned().collect());
        Ok(applied)
    }

    pub fn rev_of(&self, space_id: &str) -> u64 {
        self.inner.rev_of(space_id)
    }

    /// Removes a tab an outside view (the monitor) closed. The caller closes
    /// the shells it names.
    pub fn remove_tab(&self, tab_id: u32) -> Option<RemovedTab> {
        let removed = {
            let mut doc = self.inner.doc.lock().unwrap();
            let removed = doc.remove_tab(tab_id)?;
            doc.stamp();
            removed
        };
        self.inner.bump_rev(&removed.space_id);
        self.touch(BTreeSet::from([removed.space_id.clone()]));
        Some(removed)
    }

    /// Records (or clears) the agent conversation of a shell's pane, found by
    /// the shell's id. False when no space of this run holds the shell.
    pub fn set_leaf_session(
        &self,
        pty_id: u32,
        instance: &str,
        session: Option<ops::LeafSession>,
    ) -> bool {
        let (space_id, tab_id, leaf) = {
            let doc = self.inner.doc.lock().unwrap();
            let Some(located) = doc.locate_pty(pty_id, instance) else {
                return false;
            };
            let (space_id, tab_id, leaf) = located;
            // A hook repeats its session on every tool call; writing the same
            // one would bump the version and make every window reload.
            let already = doc.state_cloned(&space_id).is_some_and(|state| {
                ops::session_is_already(&state, tab_id, leaf, session.clone())
            });
            if already {
                return true;
            }
            (space_id, tab_id, leaf)
        };
        self.apply(
            &space_id,
            None,
            TabOp::SetLeafSession {
                tab_id,
                leaf,
                session,
            },
        )
        .is_ok()
    }

    /// Adds a tab an outside view asked for; `false` when the space is gone.
    pub fn add_terminal_tab(
        &self,
        space_id: &str,
        tab_id: u32,
        cwd: Option<&str>,
        blocks: bool,
    ) -> bool {
        {
            let mut doc = self.inner.doc.lock().unwrap();
            if !doc.add_terminal_tab(space_id, tab_id, cwd, blocks) {
                return false;
            }
            doc.stamp();
        }
        self.inner.bump_rev(space_id);
        self.touch(BTreeSet::from([space_id.to_string()]));
        true
    }

    /// Marks ids dirty and wakes the writer. The debounce restarts on every
    /// call, so a burst of edits becomes one write.
    fn touch(&self, dirty: BTreeSet<String>) {
        {
            let mut pending = self.inner.dirty.lock().unwrap();
            pending.extend(dirty);
        }
        let sender = self.inner.notify.lock().unwrap().clone();
        if let Some(sender) = sender {
            let _ = sender.send(());
        }
    }

}

/// Writes whatever is pending, then announces it. A failed write puts the ids
/// back so the next change retries them.
fn flush(inner: &Inner) {
    let dirty: BTreeSet<String> = {
        let mut pending = inner.dirty.lock().unwrap();
        std::mem::take(&mut *pending)
    };
    if dirty.is_empty() {
        return;
    }
    let write = {
        let doc = inner.doc.lock().unwrap();
        doc.write_atomic(&inner.path)
    };
    match write {
        Ok(()) => {
            for id in dirty {
                // The version was bumped by the write that marked this space
                // dirty, so every listener sees the same number.
                let space_id = dirty_key(&id);
                let payload = serde_json::json!({
                    "spaceId": space_id,
                    "rev": inner.rev_of(&space_id),
                });
                if let Err(error) = inner.app.emit("spaces:changed", payload) {
                    log::warn!("spaces:changed emit failed: {error}");
                }
            }
            // The monitor lists what the store holds, so a layout change is
            // also a change to its tab list.
            crate::modules::web_remote::refresh_tabs(&inner.app);
        }
        Err(error) => {
            log::error!("could not write {STORE_FILE}: {error}");
            let mut pending = inner.dirty.lock().unwrap();
            pending.extend(dirty);
        }
    }
}

/// Reads the file; a corrupt one is renamed aside rather than overwritten.
fn load_or_move_aside(path: &Path) -> (Document, Option<PathBuf>) {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return (Document::default(), None);
        }
        Err(error) => {
            log::warn!("could not read {}: {error}", path.display());
            return (Document::default(), None);
        }
    };
    match Document::parse(&bytes) {
        Ok(doc) => (doc, None),
        Err(error) => {
            log::warn!("{error}");
            let stamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|elapsed| elapsed.as_secs())
                .unwrap_or(0);
            let aside = path.with_extension(format!("corrupt-{stamp}.json"));
            let moved = fs::rename(path, &aside).ok().map(|_| aside);
            (Document::default(), moved)
        }
    }
}

/// Where `terax-spaces.json` lives, next to `remote-devices.json`.
pub fn store_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join(STORE_FILE))
}

/// Tab ids are handed out in blocks, one per window, so two windows can never
/// mint the same id and ids are never reused within a process. A window's leaf
/// ids come from the same counter, as they always did.
const ID_BLOCK: u32 = 4096;
static NEXT_ID_BLOCK: AtomicU32 = AtomicU32::new(1);
/// Tabs the process itself creates (the monitor's New Tab) are minted above
/// every window's range, so no window can ever hand out the same id. Never
/// reused in a process either.
const MONITOR_ID_BASE: u32 = 1 << 24;
static NEXT_MONITOR_ID: AtomicU32 = AtomicU32::new(MONITOR_ID_BASE);

/// A tab id for a tab the process creates on a view's behalf.
pub fn next_tab_id() -> u32 {
    NEXT_MONITOR_ID.fetch_add(1, Ordering::Relaxed)
}

/// The space a monitor-created tab belongs to, and the shells it took with it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RemovedTab {
    pub space_id: String,
    /// The window the registry says showed it: the one to refresh.
    pub window: String,
    pub pty_ids: Vec<u32>,
}

/// Every shell a serialized tab holds, in leaf order.
fn tab_pty_ids(tab: &Value) -> Vec<u32> {
    fn walk(node: &Value, out: &mut Vec<u32>) {
        match node.get("kind").and_then(Value::as_str) {
            Some("leaf") => {
                if let Some(id) = node.get("ptyId").and_then(Value::as_u64) {
                    if let Ok(id) = u32::try_from(id) {
                        out.push(id);
                    }
                }
            }
            Some("split") => {
                if let Some(children) = node.get("children").and_then(Value::as_array) {
                    for child in children {
                        walk(child, out);
                    }
                }
            }
            _ => {}
        }
    }
    let mut out = Vec::new();
    if let Some(tree) = tab.get("tree") {
        walk(tree, &mut out);
    }
    out
}

/// The shells of this run (`instance`) a space's layout holds. A shell
/// recorded by an earlier run is left out: its id may name another one now.
pub fn live_pty_ids(state: &Value, instance: &str) -> Vec<u32> {
    fn walk(node: &Value, instance: &str, out: &mut Vec<u32>) {
        match node.get("kind").and_then(Value::as_str) {
            Some("leaf") => {
                let live = node.get("ptyInstance").and_then(Value::as_str) == Some(instance);
                if let Some(id) = node.get("ptyId").and_then(Value::as_u64) {
                    if let (true, Ok(id)) = (live, u32::try_from(id)) {
                        out.push(id);
                    }
                }
            }
            Some("split") => {
                for child in node.get("children").and_then(Value::as_array).into_iter().flatten() {
                    walk(child, instance, out);
                }
            }
            _ => {}
        }
    }
    let mut out = Vec::new();
    for tab in state.get("tabs").and_then(Value::as_array).into_iter().flatten() {
        if let Some(tree) = tab.get("tree") {
            walk(tree, instance, &mut out);
        }
    }
    out
}

/// Reserves a block of tab ids for the calling window. Called once at boot,
/// before any tab is created.
#[tauri::command]
pub fn spaces_reserve_ids(window: Option<String>) -> u32 {
    let base = NEXT_ID_BLOCK.fetch_add(ID_BLOCK, Ordering::Relaxed);
    log::debug!(
        "reserved tab ids [{}..{}) for {}",
        base,
        base.saturating_add(ID_BLOCK),
        window.as_deref().unwrap_or("a window")
    );
    base
}

/// The window the registry says shows a space: where its tab actions land.
pub fn window_for_space(loaded: &LoadedSpaces, space_id: &str) -> Option<String> {
    loaded
        .spaces
        .iter()
        .find(|space| space.get("id").and_then(Value::as_str) == Some(space_id))
        .map(|space| view_field(space).unwrap_or(MAIN_VIEW).to_string())
}

const MAIN_VIEW: &str = "main";

/// The window that shows a space: `view`, or the older `hostWindowLabel`
/// (read both for one release).
pub fn view_field(space: &Value) -> Option<&str> {
    space
        .get("view")
        .or_else(|| space.get("hostWindowLabel"))
        .and_then(Value::as_str)
}

/// Writes both names, so a build that reads only `hostWindowLabel` agrees.
fn write_view(space: &mut serde_json::Map<String, Value>, label: &str) {
    space.insert("view".into(), Value::from(label));
    space.insert("hostWindowLabel".into(), Value::from(label));
}

/// The folder a new tab in this space starts in.
pub fn space_root(loaded: &LoadedSpaces, space_id: &str) -> Option<String> {
    loaded
        .spaces
        .iter()
        .find(|space| space.get("id").and_then(Value::as_str) == Some(space_id))
        .and_then(|space| space.get("root").and_then(Value::as_str))
        .map(str::to_string)
}

#[tauri::command]
pub fn spaces_load(store: tauri::State<'_, SpacesStore>) -> LoadedSpaces {
    store.load_data()
}

/// Applies one tab mutation and answers with the new state. `baseRev` is the
/// version the caller last saw; omitted, the op applies to whatever is there.
#[tauri::command]
pub fn spaces_apply(
    store: tauri::State<'_, SpacesStore>,
    space_id: String,
    base_rev: Option<u64>,
    op: TabOp,
) -> Result<Applied, ApplyError> {
    store.apply(&space_id, base_rev, op)
}

/// How long a window has to appear after a space is moved to it before the
/// space goes back to main.
const VIEW_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

/// Shows a space in another window (`main`, `space-<id>` or a browser's
/// relay). Only the pointer moves: the old window drops the space from its
/// screen, the new one renders it from the store and views its terminals.
/// A target that never appears leaves nothing behind: after a few seconds
/// the space is back in main.
#[tauri::command]
pub fn spaces_set_view(
    app: tauri::AppHandle,
    store: tauri::State<'_, SpacesStore>,
    space_id: String,
    label: String,
) -> Result<(), String> {
    if !store.inner.doc.lock().unwrap().has_space(&space_id) {
        return Err(format!("no space {space_id}"));
    }
    store.set_view(&space_id, &label);
    log::info!("space view space={space_id} view={label}");
    if label != MAIN_VIEW {
        let store = store.inner().clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(VIEW_TIMEOUT).await;
            use tauri::Manager;
            let shown = app.get_webview_window(&label).is_some();
            if falls_back_to_main(&store.view_of(&space_id), &label, shown) {
                log::warn!("space view space={space_id} view={label} never appeared; back to main");
                store.set_view(&space_id, MAIN_VIEW);
            }
        });
    }
    Ok(())
}

/// A move to a window that never appeared (or is gone again) is undone; one
/// a later move already replaced is left alone.
fn falls_back_to_main(view_now: &str, moved_to: &str, window_exists: bool) -> bool {
    view_now == moved_to && moved_to != MAIN_VIEW && !window_exists
}

#[tauri::command]
pub fn spaces_rev(store: tauri::State<'_, SpacesStore>, space_id: String) -> u64 {
    store.rev_of(&space_id)
}

#[tauri::command]
pub fn spaces_save_meta(store: tauri::State<'_, SpacesStore>, spaces: Vec<Value>) {
    store.save_meta(spaces);
}

#[tauri::command]
pub fn spaces_save_active(
    store: tauri::State<'_, SpacesStore>,
    id: Option<String>,
    window: Option<String>,
) {
    store.save_active(id.as_deref(), window.as_deref());
}

#[tauri::command]
pub fn spaces_save_tabs(store: tauri::State<'_, SpacesStore>, space_id: String, state: Value) {
    store.save_tabs(&space_id, state);
}

#[tauri::command]
pub fn spaces_delete_tabs(
    store: tauri::State<'_, SpacesStore>,
    pty: tauri::State<'_, crate::modules::pty::PtyState>,
    space_id: String,
) {
    // A deleted space's shells go with it, even when the window that showed
    // it (another window than the one deleting) only drops its views.
    let Some(state) = store.delete_tabs(&space_id) else {
        return;
    };
    for id in live_pty_ids(&state, &pty.instance()) {
        if let Err(error) = crate::modules::pty::close_from_view(&pty, id) {
            log::debug!("closing pty {id} of deleted space {space_id}: {error}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "terax-spaces-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn round_trips_the_file_the_plugin_store_wrote() {
        let dir = temp_dir();
        let path = dir.join(STORE_FILE);
        let body = serde_json::json!({
            "spaces": [
                {
                    "id": "sp-1",
                    "name": "alpha",
                    "root": "/tmp/alpha",
                    "env": { "kind": "local" },
                    "hostWindowLabel": "main",
                    "createdAt": 1,
                    "updatedAt": 2,
                    "futureField": "kept"
                }
            ],
            "activeId": "sp-1",
            "activeIdByWindow": { "main": "sp-1" },
            "state:sp-1": { "tabs": [], "activeTabIndex": 0 }
        });
        fs::write(&path, serde_json::to_vec(&body).unwrap()).unwrap();

        let (mut doc, moved) = load_or_move_aside(&path);
        assert!(moved.is_none());
        let loaded = doc.loaded();
        assert_eq!(loaded.spaces.len(), 1);
        assert_eq!(loaded.active_id, Value::from("sp-1"));
        assert_eq!(loaded.states.get("sp-1").unwrap()["activeTabIndex"], 0);
        // A key this build does not know must survive.
        assert_eq!(loaded.spaces[0]["futureField"], "kept");

        doc.set_state("sp-1", serde_json::json!({ "tabs": [], "activeTabIndex": 1 }));
        doc.stamp();
        doc.write_atomic(&path).unwrap();
        let written: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(written["version"], VERSION);
        assert_eq!(written["state:sp-1"]["activeTabIndex"], 1);
        assert_eq!(written["activeIdByWindow"]["main"], "sp-1");
        assert_eq!(written["spaces"][0]["futureField"], "kept");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_corrupt_file_is_moved_aside_not_overwritten() {
        let dir = temp_dir();
        let path = dir.join(STORE_FILE);
        fs::write(&path, b"{ this is not json").unwrap();

        let (doc, moved) = load_or_move_aside(&path);
        assert!(moved.is_some(), "the damaged file is kept");
        assert!(!path.exists(), "it is out of the writer's way");
        assert_eq!(doc.loaded().spaces.len(), 0);
        let aside = fs::read_to_string(moved.unwrap()).unwrap();
        assert_eq!(aside, "{ this is not json");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_missing_file_loads_empty() {
        let dir = temp_dir();
        let (doc, moved) = load_or_move_aside(&dir.join(STORE_FILE));
        assert!(moved.is_none());
        assert_eq!(doc.loaded().spaces.len(), 0);
        assert!(doc.loaded().states.is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_file_from_before_agent_sessions_loads_and_writes_back_unchanged() {
        let dir = temp_dir();
        let path = dir.join(STORE_FILE);
        let older = br#"{"spaces":[{"id":"sp-1","name":"alpha","root":"/tmp/alpha","hostWindowLabel":"main"}],"state:sp-1":{"activeTabIndex":0,"tabs":[{"id":41,"kind":"terminal","tree":{"kind":"leaf","active":true,"ptyId":7,"ptyInstance":"run-1","cwd":"/tmp"}}]}}"#;
        let document = Document::parse(older).unwrap();
        document.write_atomic(&path).unwrap();
        let written: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(written, serde_json::from_slice::<Value>(older).unwrap());
        assert!(
            written["state:sp-1"]["tabs"][0]["tree"]
                .get("session")
                .is_none(),
            "a leaf keeps no session until a hook reports one"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    fn store_doc() -> (Document, PathBuf) {
        let dir = temp_dir();
        let path = dir.join(STORE_FILE);
        let mut doc = Document::default();
        doc.set_spaces(vec![
            serde_json::json!({ "id": "sp-1", "name": "alpha", "root": "/tmp/alpha", "hostWindowLabel": "main" }),
            serde_json::json!({ "id": "sp-2", "name": "beta", "root": "/tmp/beta", "hostWindowLabel": "space-sp-2" }),
        ]);
        doc.set_state(
            "sp-1",
            serde_json::json!({
                "activeTabIndex": 2,
                "tabs": [
                    { "id": 41, "kind": "terminal", "tree": { "kind": "leaf", "active": true, "ptyId": 7 } },
                    { "id": 42, "kind": "editor", "path": "/tmp/a.rs" },
                    { "id": 43, "kind": "terminal", "tree": {
                        "kind": "split", "dir": "row", "children": [
                            { "kind": "leaf", "ptyId": 8 },
                            { "kind": "leaf", "ptyId": 9 },
                            { "kind": "leaf" }
                        ]
                    } }
                ]
            }),
        );
        doc.set_state("sp-2", serde_json::json!({ "tabs": [], "activeTabIndex": 0 }));
        (doc, path)
    }

    #[test]
    fn a_deleted_space_names_the_shells_of_this_run_it_held() {
        let (mut doc, _path) = store_doc();
        doc.set_state(
            "sp-3",
            serde_json::json!({ "tabs": [
                { "id": 51, "kind": "terminal", "tree": { "kind": "leaf", "ptyId": 4, "ptyInstance": "run-2" } },
                { "id": 52, "kind": "terminal", "tree": { "kind": "split", "dir": "row", "children": [
                    { "kind": "leaf", "ptyId": 5, "ptyInstance": "run-2" },
                    // A shell of an earlier run: its id may name another shell now.
                    { "kind": "leaf", "ptyId": 6, "ptyInstance": "run-1" }
                ] } }
            ], "activeTabIndex": 0 }),
        );
        let removed = doc.remove_state("sp-3").expect("its layout is returned");
        assert_eq!(live_pty_ids(&removed, "run-2"), vec![4, 5]);
        assert!(!doc.loaded().states.contains_key("sp-3"));
        assert!(doc.remove_state("sp-3").is_none());
    }

    #[test]
    fn a_removed_tab_names_its_space_window_and_shells() {
        let (mut doc, _path) = store_doc();
        let removed = doc.remove_tab(43).expect("the split tab is found by id");
        assert_eq!(removed.space_id, "sp-1");
        assert_eq!(removed.window, "main");
        assert_eq!(removed.pty_ids, vec![8, 9]);
        let state = doc.loaded().states.get("sp-1").cloned().unwrap();
        assert_eq!(state["tabs"].as_array().unwrap().len(), 2);
        // The active index no longer points past the list.
        assert_eq!(state["activeTabIndex"], 1);
        // Another space is untouched, and an unknown id removes nothing.
        assert_eq!(
            doc.loaded().states.get("sp-2").cloned().unwrap()["tabs"],
            serde_json::json!([])
        );
        assert!(doc.remove_tab(99).is_none());
    }

    #[test]
    fn a_tab_the_monitor_added_is_part_of_the_same_layout() {
        let (mut doc, _path) = store_doc();
        assert!(!doc.add_terminal_tab("nope", 1, Some("/tmp"), false));
        assert!(doc.add_terminal_tab("sp-2", 77, Some("/tmp/beta"), true));
        let state = doc.loaded().states.get("sp-2").cloned().unwrap();
        let tabs = state["tabs"].as_array().unwrap();
        assert_eq!(tabs.len(), 1);
        assert_eq!(tabs[0]["id"], 77);
        assert_eq!(tabs[0]["tree"]["cwd"], "/tmp/beta");
        assert_eq!(tabs[0]["tree"]["active"], true);
        assert_eq!(tabs[0]["blocks"], true);
        // It can be closed again by the id it was given.
        assert_eq!(doc.remove_tab(77).unwrap().space_id, "sp-2");
    }

    #[test]
    fn no_two_views_can_mint_the_same_tab_id() {
        let a = NEXT_ID_BLOCK.fetch_add(ID_BLOCK, Ordering::Relaxed);
        let b = NEXT_ID_BLOCK.fetch_add(ID_BLOCK, Ordering::Relaxed);
        assert_eq!(b, a + ID_BLOCK, "blocks are handed out once each");
        // The process's own ids sit above every block a window can get, so a
        // monitor-created tab never collides with one a window mints.
        let monitor = next_tab_id();
        assert!(monitor >= MONITOR_ID_BASE);
        assert!(b < MONITOR_ID_BASE);
        assert_eq!(next_tab_id(), monitor + 1, "ids are never reused");
    }

    #[test]
    fn a_set_view_moves_the_space_and_nothing_else() {
        let mut doc = Document::default();
        doc.set_spaces(vec![
            serde_json::json!({ "id": "s1", "name": "alpha", "hostWindowLabel": "main" }),
            serde_json::json!({ "id": "s2", "name": "beta" }),
        ]);
        doc.set_state("s1", serde_json::json!({ "tabs": [{ "id": 3, "kind": "terminal" }], "activeTabIndex": 0 }));
        let before = doc.state_cloned("s1");
        assert!(doc.set_view("s1", "space-s1"));
        assert_eq!(doc.window_of("s1"), "space-s1");
        assert_eq!(doc.window_of("s2"), "main");
        assert_eq!(doc.state_cloned("s1"), before, "no tab list moves");
        assert!(!doc.set_view("gone", "main"));
    }

    #[test]
    fn a_window_saving_its_space_list_cannot_move_a_view() {
        // A window's copy of the list can be older than the last move; only
        // `spaces_set_view` decides where a space is shown.
        let mut doc = Document::default();
        doc.set_spaces(vec![serde_json::json!({ "id": "s1", "name": "alpha" })]);
        doc.set_view("s1", "space-s1");
        doc.set_spaces(vec![
            serde_json::json!({ "id": "s1", "name": "renamed", "hostWindowLabel": "main" }),
            serde_json::json!({ "id": "s2", "name": "new", "hostWindowLabel": "relay-x" }),
        ]);
        assert_eq!(doc.window_of("s1"), "space-s1");
        assert_eq!(doc.spaces()[0]["name"], "renamed");
        // A space the store did not know yet keeps the view its creator gave.
        assert_eq!(doc.window_of("s2"), "relay-x");
    }

    #[test]
    fn a_view_that_never_attaches_falls_back_to_main() {
        assert!(falls_back_to_main("space-s1", "space-s1", false));
        assert!(!falls_back_to_main("space-s1", "space-s1", true), "it appeared");
        assert!(!falls_back_to_main("relay-x", "space-s1", false), "moved on since");
        assert!(!falls_back_to_main("main", "main", false));
    }

    #[test]
    fn the_views_of_a_gone_window_go_back_to_main() {
        let mut doc = Document::default();
        doc.set_spaces(vec![
            serde_json::json!({ "id": "s1", "name": "a" }),
            serde_json::json!({ "id": "s2", "name": "b" }),
        ]);
        doc.set_view("s1", "space-s1");
        doc.set_view("s2", "relay-x");
        assert_eq!(doc.reset_views_of("space-s1"), vec!["s1".to_string()]);
        assert_eq!(doc.window_of("s1"), "main");
        assert_eq!(doc.window_of("s2"), "relay-x");
    }

    #[test]
    fn a_new_space_s_view_is_written_under_both_names() {
        let mut doc = Document::default();
        doc.set_spaces(vec![serde_json::json!({ "id": "s1", "name": "a", "view": "remote-x" })]);
        let space = &doc.spaces()[0];
        assert_eq!(space.get("view").and_then(Value::as_str), Some("remote-x"));
        assert_eq!(space.get("hostWindowLabel").and_then(Value::as_str), Some("remote-x"));
    }

    #[test]
    fn a_cold_start_shows_every_space_in_main() {
        let mut doc = Document::default();
        doc.set_spaces(vec![
            serde_json::json!({ "id": "s1", "name": "a" }),
            serde_json::json!({ "id": "s2", "name": "b" }),
            serde_json::json!({ "id": "s3", "name": "c" }),
        ]);
        doc.set_view("s1", "space-s1");
        doc.set_view("s2", "remote-dev");
        doc.reset_all_views();
        for id in ["s1", "s2", "s3"] {
            assert_eq!(doc.window_of(id), "main", "{id}");
        }
    }

    #[test]
    fn every_stored_tab_gets_a_process_id_at_load() {
        let (mut doc, _path) = store_doc();
        doc.set_state(
            "sp-1",
            serde_json::json!({
                "activeTabIndex": 0,
                "tabs": [
                    { "kind": "terminal", "tree": { "kind": "leaf" } },
                    { "id": 41, "kind": "editor", "path": "/tmp/a.rs" }
                ]
            }),
        );
        let counter = std::cell::Cell::new(MONITOR_ID_BASE);
        let mint = || {
            let id = counter.get();
            counter.set(id + 1);
            id
        };
        doc.renumber_tab_ids(mint);
        let tabs = doc.loaded().states.get("sp-1").cloned().unwrap()["tabs"].clone();
        // An id saved by an older process lies inside a block this process
        // hands to a window, so a window that keeps the stored ids (2c.2)
        // would collide with its own. Above every block, they cannot.
        assert_eq!(tabs[0]["id"], MONITOR_ID_BASE);
        assert_eq!(tabs[1]["id"], MONITOR_ID_BASE + 1);
    }

    #[test]
    fn a_space_list_that_is_not_a_list_is_corrupt() {
        assert!(Document::parse(br#"{"spaces":{}}"#).is_err());
        assert!(Document::parse(br#"[]"#).is_err());
    }
}
