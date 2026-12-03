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

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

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

    pub fn set_spaces(&mut self, spaces: Vec<Value>) -> BTreeSet<String> {
        let mut dirty = BTreeSet::new();
        for space in &spaces {
            if let Some(id) = space.get("id").and_then(Value::as_str) {
                dirty.insert(id.to_string());
            }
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

    pub fn remove_state(&mut self, space_id: &str) {
        self.0.remove(&state_key(space_id));
    }

    /// Writes through a temp file in the same directory and renames it, so a
    /// crash mid-write never leaves a half-written layout.
    pub fn write_atomic(&self, path: &Path) -> Result<(), String> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        }
        let tmp = path.with_extension("json.tmp");
        let body = serde_json::to_vec_pretty(&Value::Object(self.0.clone()))
            .map_err(|error| error.to_string())?;
        fs::write(&tmp, body).map_err(|error| error.to_string())?;
        fs::rename(&tmp, path).map_err(|error| error.to_string())
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoadedSpaces {
    pub spaces: Vec<Value>,
    pub active_id: Value,
    pub active_id_by_window: Map<String, Value>,
    pub states: BTreeMap<String, Value>,
}

struct Inner {
    path: PathBuf,
    doc: Mutex<Document>,
    dirty: Mutex<BTreeSet<String>>,
    rev: AtomicU64,
    app: tauri::AppHandle,
    notify: Mutex<Option<Sender<()>>>,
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
        let (doc, moved) = load_or_move_aside(&path);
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
            rev: AtomicU64::new(0),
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
        self.inner.doc.lock().unwrap().loaded()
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
        self.touch(dirty);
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
        self.touch(BTreeSet::from([space_id.to_string()]));
    }

    pub fn delete_tabs(&self, space_id: &str) {
        {
            let mut doc = self.inner.doc.lock().unwrap();
            doc.remove_state(space_id);
            doc.stamp();
        }
        self.touch(BTreeSet::from([space_id.to_string()]));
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
            let rev = inner.rev.fetch_add(1, Ordering::Relaxed) + 1;
            for id in dirty {
                let payload = serde_json::json!({
                    "spaceId": dirty_key(&id),
                    "rev": rev,
                });
                if let Err(error) = inner.app.emit("spaces:changed", payload) {
                    log::warn!("spaces:changed emit failed: {error}");
                }
            }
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

#[tauri::command]
pub fn spaces_load(store: tauri::State<'_, SpacesStore>) -> LoadedSpaces {
    store.load_data()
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
pub fn spaces_delete_tabs(store: tauri::State<'_, SpacesStore>, space_id: String) {
    store.delete_tabs(&space_id);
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
    fn a_space_list_that_is_not_a_list_is_corrupt() {
        assert!(Document::parse(br#"{"spaces":{}}"#).is_err());
        assert!(Document::parse(br#"[]"#).is_err());
    }
}
