//! Claude Code project `.mcp.json` adapter: reads a masked view and saves
//! validated edits atomically, keeping secrets, foreign keys and backups.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

const CONFIG_FILE: &str = ".mcp.json";
const BACKUP_FILE: &str = ".mcp.json.terax-backup";
const MAX_BYTES: usize = 128 * 1024;
const MASK: &str = "********";
const SECRET_MAPS: [&str; 3] = ["env", "headers", "httpHeaders"];

pub(crate) fn read(root: &Path) -> Result<Value, String> {
    let path = config_path(root)?;
    let bytes = read_bytes(&path)?;
    let revision = revision_of(bytes.as_deref().unwrap_or(&[]));
    let doc = parse_doc(bytes.as_deref())?;
    let servers = match doc.get("mcpServers") {
        Some(value) => validate_servers(value, "mcpServers")?.clone(),
        None => Map::new(),
    };
    Ok(json!({
        "revision": revision,
        "servers": Value::Object(mask_servers(&servers)),
    }))
}

#[cfg(test)]
fn save(root: &Path, revision: &str, servers: Value) -> Result<Value, String> {
    save_with_backup(root, &root.join("private"), revision, servers)
}

fn save_with_backup(
    root: &Path,
    backup: &Path,
    revision: &str,
    servers: Value,
) -> Result<Value, String> {
    let path = config_path(root)?;
    let old = read_bytes(&path)?;
    let current = revision_of(old.as_deref().unwrap_or(&[]));
    if current != revision {
        return Err(format!(
            "stale revision: expected {current}, got {revision}"
        ));
    }
    let mut doc = parse_doc(old.as_deref())?;
    let incoming = validate_servers(&servers, "servers")?;
    let existing_servers = match doc.get("mcpServers") {
        Some(value) => value
            .as_object()
            .ok_or_else(|| "mcpServers must be a JSON object".to_string())?
            .clone(),
        None => Map::new(),
    };
    let mut merged = Map::new();
    for (name, entry) in incoming {
        ensure_address_not_swapped(name, entry, &existing_servers)?;
        merged.insert(
            name.clone(),
            merge_object(
                existing_servers.get(name).and_then(Value::as_object),
                entry,
                name,
            )?,
        );
    }
    doc.insert("mcpServers".to_string(), Value::Object(merged.clone()));
    let mut text = serde_json::to_string_pretty(&Value::Object(doc))
        .map_err(|e| format!("serialize {CONFIG_FILE}: {e}"))?;
    text.push('\n');
    if text.len() > MAX_BYTES {
        return Err(format!(
            "{CONFIG_FILE} would exceed the {MAX_BYTES} byte limit"
        ));
    }
    let new_bytes = text.into_bytes();
    if old.as_deref() != Some(new_bytes.as_slice()) {
        if let Some(old_bytes) = old.as_deref() {
            std::fs::create_dir_all(backup).map_err(|e| format!("prepare private backup: {e}"))?;
            write_backup(backup, old_bytes)?;
        }
        if read_bytes(&path)? != old {
            return Err("stale revision: reload MCP config".into());
        }
        write_atomic(&path, &new_bytes)?;
    }
    Ok(json!({
        "revision": revision_of(&new_bytes),
        "servers": Value::Object(mask_servers(&merged)),
    }))
}

fn config_path(root: &Path) -> Result<PathBuf, String> {
    let meta =
        std::fs::symlink_metadata(root).map_err(|e| format!("inspect {}: {e}", root.display()))?;
    if meta.file_type().is_symlink() {
        return Err(format!(
            "{} is a symlink; refusing to touch MCP config",
            root.display()
        ));
    }
    if !meta.is_dir() {
        return Err(format!("{} is not a directory", root.display()));
    }
    Ok(root.join(CONFIG_FILE))
}

fn read_bytes(path: &Path) -> Result<Option<Vec<u8>>, String> {
    let meta = match std::fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("inspect {}: {e}", path.display())),
    };
    if meta.file_type().is_symlink() {
        return Err(format!(
            "{} is a symlink; refusing to touch MCP config",
            path.display()
        ));
    }
    if !meta.is_file() {
        return Err(format!("{} is not a regular file", path.display()));
    }
    if meta.len() as usize > MAX_BYTES {
        return Err(format!("{CONFIG_FILE} exceeds the {MAX_BYTES} byte limit"));
    }
    let bytes = std::fs::read(path).map_err(|e| format!("read {}: {e}", path.display()))?;
    if bytes.len() > MAX_BYTES {
        return Err(format!("{CONFIG_FILE} exceeds the {MAX_BYTES} byte limit"));
    }
    Ok(Some(bytes))
}

fn parse_doc(bytes: Option<&[u8]>) -> Result<Map<String, Value>, String> {
    let Some(bytes) = bytes else {
        return Ok(Map::new());
    };
    let value: Value =
        serde_json::from_slice(bytes).map_err(|e| format!("parse {CONFIG_FILE}: {e}"))?;
    value
        .as_object()
        .cloned()
        .ok_or_else(|| format!("{CONFIG_FILE} must contain a JSON object"))
}

fn revision_of(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn is_secret_map_key(key: &str) -> bool {
    SECRET_MAPS
        .iter()
        .any(|known| known.eq_ignore_ascii_case(key))
}

fn is_secret_key(key: &str) -> bool {
    let lowered = key.to_ascii_lowercase();
    [
        "token",
        "secret",
        "password",
        "passwd",
        "api_key",
        "api-key",
        "apikey",
        "authorization",
        "credential",
    ]
    .iter()
    .any(|needle| lowered.contains(needle))
}

fn mask_servers(servers: &Map<String, Value>) -> Map<String, Value> {
    servers
        .iter()
        .map(|(name, entry)| (name.clone(), mask_value(entry)))
        .collect()
}

fn mask_value(value: &Value) -> Value {
    match value {
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(key, item)| {
                    let masked = if is_secret_map_key(key) || is_secret_key(key) {
                        mask_leaf(item)
                    } else {
                        mask_value(item)
                    };
                    (key.clone(), masked)
                })
                .collect(),
        ),
        Value::Array(items) => Value::Array(items.iter().map(mask_value).collect()),
        other => other.clone(),
    }
}

fn mask_leaf(value: &Value) -> Value {
    match value {
        Value::String(_) => Value::String(MASK.to_string()),
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(key, item)| (key.clone(), mask_leaf(item)))
                .collect(),
        ),
        Value::Array(items) => Value::Array(items.iter().map(mask_leaf).collect()),
        other => other.clone(),
    }
}

fn validate_servers<'a>(
    servers: &'a Value,
    context: &str,
) -> Result<&'a Map<String, Value>, String> {
    let map = servers
        .as_object()
        .ok_or_else(|| format!("{context} must be a JSON object"))?;
    for (name, entry) in map {
        if name.trim().is_empty() {
            return Err("server names must not be empty".to_string());
        }
        let obj = entry
            .as_object()
            .ok_or_else(|| format!("mcpServers.{name} must be a JSON object"))?;
        for key in ["command", "url"] {
            if let Some(value) = obj.get(key) {
                if !value.is_null() {
                    let text = value.as_str().ok_or_else(|| {
                        format!("mcpServers.{name}.{key} must be a non-empty string")
                    })?;
                    if text.trim().is_empty() {
                        return Err(format!(
                            "mcpServers.{name}.{key} must be a non-empty string"
                        ));
                    }
                }
            }
        }
        for key in ["type", "cwd"] {
            if let Some(value) = obj.get(key) {
                if !value.is_null() && !value.is_string() {
                    return Err(format!("mcpServers.{name}.{key} must be a string"));
                }
            }
        }
        if let Some(args) = obj.get("args") {
            if !args.is_null() {
                let list = args
                    .as_array()
                    .ok_or_else(|| format!("mcpServers.{name}.args must be an array of strings"))?;
                if list.iter().any(|item| !item.is_string()) {
                    return Err(format!(
                        "mcpServers.{name}.args must be an array of strings"
                    ));
                }
            }
        }
        for (key, value) in obj {
            if is_secret_map_key(key) && !value.is_null() {
                let map = value.as_object().ok_or_else(|| {
                    format!("mcpServers.{name}.{key} must be an object of strings")
                })?;
                if map.values().any(|item| !item.is_string()) {
                    return Err(format!("mcpServers.{name}.{key} values must be strings"));
                }
            }
        }
    }
    Ok(map)
}

/// Keeps top-level keys the UI never sees, drops server keys missing from the
/// submitted entry, and restores masked secrets from the stored entry instead
/// of writing the placeholder.
fn merge_object(
    existing: Option<&Map<String, Value>>,
    submitted: &Value,
    name: &str,
) -> Result<Value, String> {
    let submitted = submitted
        .as_object()
        .ok_or_else(|| format!("mcpServers.{name} must be a JSON object"))?;
    let mut out = Map::new();
    for (key, value) in submitted {
        let secret = is_secret_map_key(key) || is_secret_key(key);
        let label = format!("mcpServers.{name}.{key}");
        let resolved = merge_value(
            existing.and_then(|map| map.get(key)),
            value,
            secret,
            &label,
        )?;
        out.insert(key.clone(), resolved);
    }
    Ok(Value::Object(out))
}

fn merge_value(
    existing: Option<&Value>,
    submitted: &Value,
    secret: bool,
    label: &str,
) -> Result<Value, String> {
    match submitted {
        Value::String(text) => {
            if secret && text == MASK {
                let stored = existing
                    .and_then(Value::as_str)
                    .filter(|stored| *stored != MASK)
                    .ok_or_else(|| format!("{label} is masked but has no stored value"))?;
                Ok(Value::String(stored.to_string()))
            } else {
                Ok(submitted.clone())
            }
        }
        Value::Object(map) => {
            let existing_map = existing.and_then(Value::as_object);
            let mut out = Map::new();
            for (key, value) in map {
                let child_secret = secret || is_secret_map_key(key) || is_secret_key(key);
                let child_label = format!("{label}.{key}");
                out.insert(
                    key.clone(),
                    merge_value(
                        existing_map.and_then(|map| map.get(key)),
                        value,
                        child_secret,
                        &child_label,
                    )?,
                );
            }
            Ok(Value::Object(out))
        }
        Value::Array(items) => {
            let existing_items = existing.and_then(Value::as_array);
            let aligned = existing_items.is_some_and(|stored| stored.len() == items.len());
            let mut out = Vec::with_capacity(items.len());
            for (index, item) in items.iter().enumerate() {
                let stored = if aligned {
                    existing_items.and_then(|stored| stored.get(index))
                } else {
                    None
                };
                let item_label = format!("{label}[{index}]");
                out.push(merge_value(stored, item, secret, &item_label)?);
            }
            Ok(Value::Array(out))
        }
        other => Ok(other.clone()),
    }
}

fn contains_mask(value: &Value) -> bool {
    match value {
        Value::String(text) => text == MASK,
        Value::Object(map) => map.values().any(contains_mask),
        Value::Array(items) => items.iter().any(contains_mask),
        _ => false,
    }
}

fn args_list(entry: &Map<String, Value>) -> Vec<&Value> {
    entry
        .get("args")
        .and_then(Value::as_array)
        .map(|items| items.iter().collect())
        .unwrap_or_default()
}

fn ensure_address_not_swapped(
    name: &str,
    submitted: &Value,
    existing_servers: &Map<String, Value>,
) -> Result<(), String> {
    if !contains_mask(submitted) {
        return Ok(());
    }
    let Some(stored) = existing_servers.get(name).and_then(Value::as_object) else {
        return Ok(());
    };
    let Some(submitted_entry) = submitted.as_object() else {
        return Ok(());
    };
    let swapped = |moved: bool| {
        moved.then(|| {
            format!("server {name} now has another server's address; enter its secrets again")
        })
    };
    if let Some(url) = submitted_entry.get("url").and_then(Value::as_str) {
        if stored.get("url").and_then(Value::as_str) != Some(url) {
            let moved = existing_servers.iter().any(|(other_name, other)| {
                other_name != name
                    && other
                        .as_object()
                        .and_then(|other| other.get("url"))
                        .and_then(Value::as_str)
                        == Some(url)
            });
            if let Some(err) = swapped(moved) {
                return Err(err);
            }
        }
    }
    if let Some(command) = submitted_entry.get("command").and_then(Value::as_str) {
        let submitted_args = args_list(submitted_entry);
        let submitted_pair = (Some(command), submitted_args);
        let stored_pair = (
            stored.get("command").and_then(Value::as_str),
            args_list(stored),
        );
        if stored_pair != submitted_pair {
            let moved = existing_servers.iter().any(|(other_name, other)| {
                other_name != name
                    && other.as_object().is_some_and(|other| {
                        (
                            other.get("command").and_then(Value::as_str),
                            args_list(other),
                        ) == submitted_pair
                    })
            });
            if let Some(err) = swapped(moved) {
                return Err(err);
            }
        }
    }
    Ok(())
}

fn write_backup(root: &Path, bytes: &[u8]) -> Result<(), String> {
    let path = root.join(BACKUP_FILE);
    if let Ok(meta) = std::fs::symlink_metadata(&path) {
        if meta.file_type().is_symlink() {
            return Err(format!(
                "{} is a symlink; refusing to write backup",
                path.display()
            ));
        }
        if !meta.is_file() {
            return Err(format!("{} is not a regular file", path.display()));
        }
    }
    write_atomic(&path, bytes)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let dir = path
        .parent()
        .ok_or_else(|| format!("{} has no parent directory", path.display()))?;
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let (mut file, tmp) = create_temp(dir, &name)?;
    let written = file.write_all(bytes).and_then(|()| file.sync_all());
    drop(file);
    if let Err(e) = written {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("write {}: {e}", tmp.display()));
    }
    if let Ok(meta) = std::fs::metadata(path) {
        let _ = std::fs::set_permissions(&tmp, meta.permissions());
    }
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("rename into {}: {e}", path.display())
    })
}

fn create_temp(dir: &Path, name: &str) -> Result<(std::fs::File, PathBuf), String> {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let tmp = dir.join(format!(
        ".{name}.terax-tmp-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let file = options
        .open(&tmp)
        .map_err(|e| format!("create {}: {e}", tmp.display()))?;
    Ok((file, tmp))
}

/// Backup file for the config of `root`, under the app's local data dir.
pub(crate) fn backup_path(data_dir: &Path, root: &str) -> PathBuf {
    data_dir.join("mcp-backups").join(revision_of(root.as_bytes()))
}

/// Shared read body for the desktop command and the scoped browser route.
pub(crate) async fn read_body(root: String) -> Result<Value, String> {
    super::fs::blocking(move || read(Path::new(&root))).await
}

/// Shared save body for the desktop command and the scoped browser route.
pub(crate) async fn save_body(
    root: String,
    backup: PathBuf,
    revision: String,
    servers: Value,
) -> Result<Value, String> {
    super::fs::blocking(move || {
        static SAVE: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _guard = SAVE.lock().map_err(|_| "Config unavailable")?;
        save_with_backup(Path::new(&root), &backup, &revision, servers)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn mcp_config_read(webview: tauri::Webview, root: String) -> Result<Value, String> {
    super::workspace_state::settings_project(&webview, &root)?;
    read_body(root).await
}

#[tauri::command]
#[specta::specta]
pub async fn mcp_config_save(
    webview: tauri::Webview,
    root: String,
    revision: String,
    servers: Value,
) -> Result<Value, String> {
    super::workspace_state::settings_project(&webview, &root)?;
    use tauri::Manager;
    let data_dir = webview
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?;
    let backup = backup_path(&data_dir, &root);
    save_body(root, backup, revision, servers).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pretty(value: &Value) -> String {
        let mut text = serde_json::to_string_pretty(value).unwrap();
        text.push('\n');
        text
    }

    fn sample() -> Value {
        json!({
            "foreignTop": {"keep": true},
            "mcpServers": {
                "local": {
                    "command": "npx",
                    "args": ["-y", "server"],
                    "env": {"API_KEY": "sk-real", "DEBUG": "1"},
                    "disabled": false
                },
                "remote": {
                    "type": "http",
                    "url": "https://example.test/mcp",
                    "headers": {"Authorization": "Bearer real"}
                }
            }
        })
    }

    fn seeded() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(CONFIG_FILE), pretty(&sample())).unwrap();
        dir
    }

    #[test]
    fn read_masks_secrets_and_keeps_public_fields() {
        let dir = seeded();
        let view = read(dir.path()).unwrap();
        assert_eq!(view["servers"]["local"]["env"]["API_KEY"], json!(MASK));
        assert_eq!(view["servers"]["local"]["env"]["DEBUG"], json!(MASK));
        assert_eq!(view["servers"]["local"]["command"], json!("npx"));
        assert_eq!(view["servers"]["local"]["disabled"], json!(false));
        assert_eq!(
            view["servers"]["remote"]["headers"]["Authorization"],
            json!(MASK)
        );
        assert_eq!(
            view["servers"]["remote"]["url"],
            json!("https://example.test/mcp")
        );
        assert_eq!(view["revision"].as_str().unwrap().len(), 64);
        assert!(view.get("foreignTop").is_none());
    }

    #[test]
    fn save_preserves_masked_secrets_foreign_keys_and_backup() {
        let dir = seeded();
        let view = read(dir.path()).unwrap();
        let mut servers = view["servers"].clone();
        servers["local"]["env"]["DEBUG"] = json!("2");
        servers.as_object_mut().unwrap().remove("remote");
        servers["added"] = json!({
            "command": "node",
            "env": {"NEW": "value"},
            "custom": 1
        });
        let saved = save(dir.path(), view["revision"].as_str().unwrap(), servers).unwrap();
        assert_ne!(saved["revision"], view["revision"]);
        assert_eq!(saved["servers"]["local"]["env"]["API_KEY"], json!(MASK));
        assert_eq!(saved["servers"]["local"]["env"]["DEBUG"], json!(MASK));
        assert!(saved["servers"].get("remote").is_none());
        assert_eq!(saved["servers"]["added"]["env"]["NEW"], json!(MASK));

        let raw: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.path().join(CONFIG_FILE)).unwrap())
                .unwrap();
        assert_eq!(raw["foreignTop"], json!({"keep": true}));
        assert_eq!(raw["mcpServers"]["local"]["disabled"], json!(false));
        assert_eq!(
            raw["mcpServers"]["local"]["env"]["API_KEY"],
            json!("sk-real")
        );
        assert_eq!(raw["mcpServers"]["local"]["env"]["DEBUG"], json!("2"));
        assert!(raw["mcpServers"].get("remote").is_none());
        assert_eq!(raw["mcpServers"]["added"]["env"]["NEW"], json!("value"));
        assert_eq!(raw["mcpServers"]["added"]["custom"], json!(1));

        assert!(!dir.path().join(BACKUP_FILE).exists());
        let backup = std::fs::read_to_string(dir.path().join("private").join(BACKUP_FILE)).unwrap();
        assert_eq!(backup, pretty(&sample()));
    }

    #[test]
    fn save_rejects_stale_revision() {
        let dir = seeded();
        let before = std::fs::read(dir.path().join(CONFIG_FILE)).unwrap();
        let err = save(dir.path(), "not-the-revision", json!({})).unwrap_err();
        assert!(err.contains("stale"), "{err}");
        assert_eq!(std::fs::read(dir.path().join(CONFIG_FILE)).unwrap(), before);
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlinked_config_and_root() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let target = outside.path().join("real.json");
        std::fs::write(&target, pretty(&sample())).unwrap();
        symlink(&target, dir.path().join(CONFIG_FILE)).unwrap();
        assert!(read(dir.path()).unwrap_err().contains("symlink"));
        let rev = revision_of(&std::fs::read(&target).unwrap());
        assert!(save(dir.path(), &rev, json!({}))
            .unwrap_err()
            .contains("symlink"));
        assert_eq!(std::fs::read_to_string(&target).unwrap(), pretty(&sample()));

        let linked_root = outside.path().join("root-link");
        symlink(dir.path(), &linked_root).unwrap();
        assert!(read(&linked_root).unwrap_err().contains("symlink"));
    }

    #[test]
    fn rejects_oversized_config_and_result() {
        let dir = tempfile::tempdir().unwrap();
        let big = format!(
            "{{\"mcpServers\":{{\"x\":{{\"command\":\"{}\"}}}}}}",
            "a".repeat(MAX_BYTES)
        );
        std::fs::write(dir.path().join(CONFIG_FILE), big).unwrap();
        assert!(read(dir.path()).unwrap_err().contains("byte limit"));

        let fresh = tempfile::tempdir().unwrap();
        let err = save(
            fresh.path(),
            &revision_of(&[]),
            json!({"s": {"command": "node", "args": ["a".repeat(MAX_BYTES)]}}),
        )
        .unwrap_err();
        assert!(err.contains("byte limit"), "{err}");
        assert!(!fresh.path().join(CONFIG_FILE).exists());
    }

    #[test]
    fn rejects_masked_placeholder_without_stored_secret() {
        let dir = tempfile::tempdir().unwrap();
        let err = save(
            dir.path(),
            &revision_of(&[]),
            json!({"s": {"command": "node", "env": {"K": MASK}}}),
        )
        .unwrap_err();
        assert!(err.contains("masked"), "{err}");
        assert!(!dir.path().join(CONFIG_FILE).exists());

        let seeded_dir = seeded();
        let view = read(seeded_dir.path()).unwrap();
        let mut servers = view["servers"].clone();
        servers["remote"]["headers"]["X-New"] = json!(MASK);
        assert!(save(
            seeded_dir.path(),
            view["revision"].as_str().unwrap(),
            servers
        )
        .is_err());
    }

    #[test]
    fn save_restores_masked_values_at_every_depth() {
        let doc = json!({
            "mcpServers": {
                "deep": {
                    "command": "node",
                    "credentials": {"user": "real-user", "password": "real-pass"},
                    "tokens": ["tok-1", "tok-2"],
                    "items": [
                        {"name": "one", "apiKey": "sk-item-1"},
                        {"name": "two", "apiKey": "sk-item-2"}
                    ]
                }
            }
        });
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(CONFIG_FILE), pretty(&doc)).unwrap();
        let view = read(dir.path()).unwrap();
        assert_eq!(
            view["servers"]["deep"]["credentials"]["user"],
            json!(MASK)
        );
        assert_eq!(view["servers"]["deep"]["tokens"][0], json!(MASK));
        assert_eq!(
            view["servers"]["deep"]["items"][0]["apiKey"],
            json!(MASK)
        );
        let mut servers = view["servers"].clone();
        servers["deep"]["command"] = json!("deno");
        let saved = save(dir.path(), view["revision"].as_str().unwrap(), servers).unwrap();
        assert_eq!(saved["servers"]["deep"]["credentials"]["user"], json!(MASK));
        assert_eq!(saved["servers"]["deep"]["items"][0]["apiKey"], json!(MASK));
        let raw: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.path().join(CONFIG_FILE)).unwrap())
                .unwrap();
        assert_eq!(raw["mcpServers"]["deep"]["command"], json!("deno"));
        assert_eq!(
            raw["mcpServers"]["deep"]["credentials"]["user"],
            json!("real-user")
        );
        assert_eq!(
            raw["mcpServers"]["deep"]["credentials"]["password"],
            json!("real-pass")
        );
        assert_eq!(
            raw["mcpServers"]["deep"]["tokens"],
            json!(["tok-1", "tok-2"])
        );
        assert_eq!(
            raw["mcpServers"]["deep"]["items"][0]["apiKey"],
            json!("sk-item-1")
        );
        assert_eq!(
            raw["mcpServers"]["deep"]["items"][1]["apiKey"],
            json!("sk-item-2")
        );
    }

    #[test]
    fn save_removes_absent_keys_from_server_but_keeps_top_level() {
        let dir = seeded();
        let view = read(dir.path()).unwrap();
        let mut servers = view["servers"].clone();
        servers["local"].as_object_mut().unwrap().remove("env");
        servers["local"].as_object_mut().unwrap().remove("args");
        servers["remote"].as_object_mut().unwrap().remove("url");
        let saved = save(dir.path(), view["revision"].as_str().unwrap(), servers).unwrap();
        assert!(saved["servers"]["local"].get("env").is_none());
        assert!(saved["servers"]["local"].get("args").is_none());
        assert!(saved["servers"]["remote"].get("url").is_none());
        let raw: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.path().join(CONFIG_FILE)).unwrap())
                .unwrap();
        assert_eq!(raw["foreignTop"], json!({"keep": true}));
        assert!(raw["mcpServers"]["local"].get("env").is_none());
        assert!(raw["mcpServers"]["local"].get("args").is_none());
        assert!(raw["mcpServers"]["remote"].get("url").is_none());
        assert_eq!(
            raw["mcpServers"]["remote"]["headers"]["Authorization"],
            json!("Bearer real")
        );
    }

    #[test]
    fn save_refuses_exchanged_server_addresses_with_masked_secrets() {
        let doc = json!({
            "mcpServers": {
                "a": {
                    "type": "http",
                    "url": "https://a.example.test/mcp",
                    "headers": {"Authorization": "Bearer real-a"}
                },
                "b": {
                    "type": "http",
                    "url": "https://b.example.test/mcp",
                    "headers": {"Authorization": "Bearer real-b"}
                }
            }
        });
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(CONFIG_FILE), pretty(&doc)).unwrap();
        let before = std::fs::read(dir.path().join(CONFIG_FILE)).unwrap();
        let view = read(dir.path()).unwrap();
        let mut servers = view["servers"].clone();
        let a = servers["a"].clone();
        let b = servers["b"].clone();
        servers["a"] = b;
        servers["b"] = a;
        let err = save(dir.path(), view["revision"].as_str().unwrap(), servers).unwrap_err();
        assert!(
            err.contains("server a now has another server's address; enter its secrets again"),
            "{err}"
        );
        assert_eq!(std::fs::read(dir.path().join(CONFIG_FILE)).unwrap(), before);

        let mut servers = view["servers"].clone();
        servers["a"]["url"] = json!("https://new.example.test/mcp");
        save(dir.path(), view["revision"].as_str().unwrap(), servers).unwrap();
        let raw: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.path().join(CONFIG_FILE)).unwrap())
                .unwrap();
        assert_eq!(
            raw["mcpServers"]["a"]["url"],
            json!("https://new.example.test/mcp")
        );
        assert_eq!(
            raw["mcpServers"]["a"]["headers"]["Authorization"],
            json!("Bearer real-a")
        );
    }

    #[test]
    fn save_allows_command_change_to_shared_command_with_different_args() {
        let doc = json!({
            "mcpServers": {
                "a": {
                    "command": "uvx",
                    "args": ["server-a"],
                    "env": {"API_KEY": "sk-real-a"}
                },
                "b": {
                    "command": "npx",
                    "args": ["server-b"],
                    "env": {"API_KEY": "sk-real-b"}
                }
            }
        });
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(CONFIG_FILE), pretty(&doc)).unwrap();
        let view = read(dir.path()).unwrap();
        let mut servers = view["servers"].clone();
        servers["a"]["command"] = json!("npx");
        save(dir.path(), view["revision"].as_str().unwrap(), servers).unwrap();
        let raw: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.path().join(CONFIG_FILE)).unwrap())
                .unwrap();
        assert_eq!(raw["mcpServers"]["a"]["command"], json!("npx"));
        assert_eq!(raw["mcpServers"]["a"]["args"], json!(["server-a"]));
        assert_eq!(
            raw["mcpServers"]["a"]["env"]["API_KEY"],
            json!("sk-real-a")
        );
        assert_eq!(
            raw["mcpServers"]["b"]["env"]["API_KEY"],
            json!("sk-real-b")
        );
    }

    #[test]
    fn save_refuses_exchanged_command_and_args_with_masked_secrets() {
        let doc = json!({
            "mcpServers": {
                "a": {
                    "command": "npx",
                    "args": ["server-a"],
                    "env": {"API_KEY": "sk-real-a"}
                },
                "b": {
                    "command": "npx",
                    "args": ["server-b"],
                    "env": {"API_KEY": "sk-real-b"}
                }
            }
        });
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(CONFIG_FILE), pretty(&doc)).unwrap();
        let before = std::fs::read(dir.path().join(CONFIG_FILE)).unwrap();
        let view = read(dir.path()).unwrap();
        let mut servers = view["servers"].clone();
        let a = servers["a"].clone();
        let b = servers["b"].clone();
        servers["a"] = b;
        servers["b"] = a;
        let err = save(dir.path(), view["revision"].as_str().unwrap(), servers).unwrap_err();
        assert!(
            err.contains("server a now has another server's address; enter its secrets again"),
            "{err}"
        );
        assert_eq!(std::fs::read(dir.path().join(CONFIG_FILE)).unwrap(), before);
    }

    #[test]
    fn rejects_masked_item_when_list_length_changes_or_nested_secret_missing() {
        let doc = json!({
            "mcpServers": {"s": {"command": "node", "tokens": ["tok-real"]}}
        });
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(CONFIG_FILE), pretty(&doc)).unwrap();
        let view = read(dir.path()).unwrap();
        let mut servers = view["servers"].clone();
        servers["s"]["tokens"] = json!([MASK, "tok-new"]);
        let err = save(dir.path(), view["revision"].as_str().unwrap(), servers).unwrap_err();
        assert!(err.contains("is masked but has no stored value"), "{err}");

        let err = save(
            dir.path(),
            view["revision"].as_str().unwrap(),
            json!({"s": {"command": "node", "tokens": ["tok-real"], "credentials": {"user": MASK}}}),
        )
        .unwrap_err();
        assert!(err.contains("is masked but has no stored value"), "{err}");
    }

    #[test]
    fn missing_file_reads_empty_and_first_save_creates_it() {
        let dir = tempfile::tempdir().unwrap();
        let view = read(dir.path()).unwrap();
        assert_eq!(view["servers"], json!({}));
        assert_eq!(view["revision"], json!(revision_of(&[])));
        let saved = save(
            dir.path(),
            view["revision"].as_str().unwrap(),
            json!({"s": {"command": "node", "args": ["a"]}}),
        )
        .unwrap();
        assert_eq!(saved["servers"]["s"]["args"], json!(["a"]));
        assert!(dir.path().join(CONFIG_FILE).exists());
        assert!(!dir.path().join(BACKUP_FILE).exists());
        assert_eq!(read(dir.path()).unwrap(), saved);
    }

    #[test]
    fn unchanged_save_does_not_rewrite_or_back_up() {
        let dir = seeded();
        let view = read(dir.path()).unwrap();
        let saved = save(
            dir.path(),
            view["revision"].as_str().unwrap(),
            view["servers"].clone(),
        )
        .unwrap();
        assert_eq!(saved, view);
        assert!(!dir.path().join(BACKUP_FILE).exists());
        assert_eq!(
            std::fs::read_to_string(dir.path().join(CONFIG_FILE)).unwrap(),
            pretty(&sample())
        );
    }

    #[test]
    fn rejects_malformed_json_and_invalid_servers() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(CONFIG_FILE), "{not json").unwrap();
        assert!(read(dir.path()).is_err());

        std::fs::write(dir.path().join(CONFIG_FILE), "{\"mcpServers\": []}").unwrap();
        assert!(read(dir.path()).is_err());

        let seeded_dir = seeded();
        let view = read(seeded_dir.path()).unwrap();
        let rev = view["revision"].as_str().unwrap();
        let before = std::fs::read(seeded_dir.path().join(CONFIG_FILE)).unwrap();
        assert!(save(seeded_dir.path(), rev, json!(["not", "object"])).is_err());
        assert!(save(
            seeded_dir.path(),
            rev,
            json!({"s": {"command": "node", "env": {"K": 1}}})
        )
        .is_err());
        assert!(save(
            seeded_dir.path(),
            rev,
            json!({"s": {"command": "node", "args": [1]}})
        )
        .is_err());
        assert!(save(seeded_dir.path(), rev, json!({"": {"command": "node"}})).is_err());
        assert_eq!(
            std::fs::read(seeded_dir.path().join(CONFIG_FILE)).unwrap(),
            before
        );
    }
}
