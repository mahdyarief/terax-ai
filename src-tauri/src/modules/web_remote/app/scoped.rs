//! Scoped Solid remote documents (`/api/app/invoke` table routes).
//!
//! A `RemoteDocument` is keyed by an opaque stream token and carries
//! session-local selection, subscriptions and explorer root ownership.
//! It never holds locks across await and is cancelled when device or
//! session scope stops being current.

use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use tauri::Manager as _;

use super::super::access::{AccessError, AccessScope};

/// Poll budget for `state_poll` (contract: up to 15 s).
pub const POLL_WAIT: Duration = Duration::from_secs(15);

#[derive(Clone, Debug)]
pub struct ExplorerRootRec {
    pub space_id: String,
    /// Canonical confined root (display path kept separately by native).
    pub canonical: PathBuf,
    pub display: String,
    pub env_kind: String,
}

/// One scoped browser document/session.
#[derive(Clone)]
pub struct RemoteDocument {
    pub session_id: String,
    pub device_id: String,
    pub document_id: String,
    pub grant_epoch: u64,
    pub subscriptions: BTreeSet<String>,
    pub selected_space: Option<String>,
    pub focused_tab: Option<u32>,
    pub rev: u64,
    pub explorer_roots: HashMap<String, ExplorerRootRec>,
    /// Full scoped snapshot is owed before the next poll frame batch.
    pub needs_snapshot: bool,
    /// A long poll is currently in flight for this token.
    pub poll_in_flight: bool,
}

impl RemoteDocument {
    pub fn new(scope: &AccessScope) -> Self {
        Self {
            session_id: scope.session_id.clone(),
            device_id: scope.device_id.clone(),
            document_id: scope.document_id.clone(),
            grant_epoch: scope.grant_epoch,
            subscriptions: BTreeSet::new(),
            selected_space: None,
            focused_tab: None,
            rev: 1,
            explorer_roots: HashMap::new(),
            needs_snapshot: true,
            poll_in_flight: false,
        }
    }

    pub fn bump(&mut self) {
        self.rev = self.rev.saturating_add(1).max(1);
    }

    pub fn matches_scope(&self, scope: &AccessScope) -> bool {
        self.device_id == scope.device_id
            && self.grant_epoch == scope.grant_epoch
            && (scope.session_id.is_empty() || self.session_id == scope.session_id)
            && (scope.document_id.is_empty() || self.document_id == scope.document_id)
    }
}

pub type DocumentMap = Mutex<HashMap<String, RemoteDocument>>;

pub fn mint_token() -> String {
    super::super::access::mint_document_nonce()
}

/// Legal scoped topics: `workspace`, `space:<id>`, `explorer:<rootId>`,
/// `explorer:<rootId>:meta`. Anything else is `invalid_topic`.
pub fn legal_topic(topic: &str) -> bool {
    if topic == "workspace" {
        return true;
    }
    if let Some(id) = topic.strip_prefix("space:") {
        return !id.is_empty() && !id.contains(':') && !id.contains('/');
    }
    if let Some(rest) = topic.strip_prefix("explorer:") {
        let root = rest.strip_suffix(":meta").unwrap_or(rest);
        return !root.is_empty() && !root.contains('/') && !root.contains(':');
    }
    false
}

pub fn topic_kind(topic: &str) -> &'static str {
    if topic == "workspace" {
        "workspace"
    } else if topic.starts_with("space:") {
        "space"
    } else if topic.ends_with(":meta") {
        "explorer-meta"
    } else {
        "explorer"
    }
}

/// Confines `path` under `root`: absolute paths only, `..` components
/// rejected, and canonical (symlink-resolved) result must stay inside the
/// canonical root. Returns the display path to hand to native explorer.
pub fn confine(root_display: &str, root_canonical: &Path, path: &str) -> Result<String, AccessError> {
    let p = Path::new(path);
    if !p.is_absolute() {
        return Err(AccessError::invalid_request("path must be absolute"));
    }
    if p.components().any(|c| c == std::path::Component::ParentDir) {
        return Err(AccessError::invalid_request("path escapes explorer root"));
    }
    // Symlink confinement when the target exists (always for expand/refresh
    // of loaded dirs); a missing target cannot be canonicalized but also
    // cannot be inside via symlink swap within this call.
    if let Ok(canon) = std::fs::canonicalize(p) {
        if !canon.starts_with(root_canonical) {
            return Err(AccessError::invalid_request("path escapes explorer root"));
        }
    }
    // Display-level confinement (covers not-yet-existing descendants).
    let root_norm = root_display.trim_end_matches('/');
    if path != root_norm && !path.starts_with(&format!("{root_norm}/")) {
        return Err(AccessError::invalid_request("path escapes explorer root"));
    }
    Ok(path.to_string())
}

/// Parses `{bootId, rev}` base stamps (contract decimal-string rev).
pub fn parse_base(base: &serde_json::Value) -> Result<(String, u64), AccessError> {
    let boot = base
        .get("bootId")
        .and_then(|v| v.as_str())
        .ok_or_else(|| AccessError::invalid_request("missing base.bootId"))?
        .to_string();
    let rev_raw = base.get("rev").ok_or_else(|| AccessError::invalid_request("missing base.rev"))?;
    let rev = match rev_raw {
        serde_json::Value::String(s) => s
            .trim()
            .parse::<u64>()
            .map_err(|_| AccessError::invalid_request("invalid base.rev"))?,
        serde_json::Value::Number(n) => n
            .as_u64()
            .ok_or_else(|| AccessError::invalid_request("invalid base.rev"))?,
        _ => return Err(AccessError::invalid_request("invalid base.rev")),
    };
    Ok((boot, rev))
}

pub fn invalid_topic(topic: &str) -> AccessError {
    AccessError::new("invalid_topic", &format!("invalid topic: {topic}"))
}

pub fn stream_expired(message: &str) -> AccessError {
    AccessError::new("stream_expired", message)
}

pub const SCOPED_COMMANDS: &[&str] = &[
    "state_stream_open",
    "state_subscribe",
    "state_unsubscribe",
    "state_poll",
    "workspace_command",
    "explorer_open",
    "explorer_set_expanded",
    "explorer_refresh",
    "explorer_set_preferences",
];

/// Canonical decimal-string rev for a poll `since` argument.
pub fn parse_since(args: &serde_json::Value) -> Result<u64, AccessError> {
    let raw = args
        .get("since")
        .ok_or_else(|| AccessError::invalid_request("missing since"))?;
    match raw {
        serde_json::Value::String(s) => s
            .trim()
            .parse::<u64>()
            .map_err(|_| AccessError::invalid_request("invalid since")),
        serde_json::Value::Number(n) => n
            .as_u64()
            .ok_or_else(|| AccessError::invalid_request("invalid since")),
        _ => Err(AccessError::invalid_request("invalid since")),
    }
}

/// Relay webview label for a scoped session (explorer owner identity).
pub fn relay_label(
    app: &tauri::AppHandle,
    scope: &AccessScope,
) -> Result<String, AccessError> {
    let state = app.state::<super::super::WebRemoteState>();
    let Some(relay) = state.relay_sessions() else {
        return Err(AccessError::workspace_unavailable("relay unavailable"));
    };
    relay
        .lookup_scoped(&scope.session_id, &scope.device_id, &scope.document_id, scope.grant_epoch)

}

pub fn relay_webview(
    app: &tauri::AppHandle,
    label: &str,
) -> Result<tauri::Webview, AccessError> {
    let window = app
        .get_webview_window(label)
        .ok_or_else(|| AccessError::not_found("relay webview unavailable"))?;
    Ok(window.as_ref().clone())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn topics_are_exactly_the_legal_forms() {
        assert!(legal_topic("workspace"));
        assert!(legal_topic("space:default"));
        assert!(legal_topic("explorer:7"));
        assert!(legal_topic("explorer:7:meta"));
        assert!(!legal_topic("settings"));
        assert!(!legal_topic("space:"));
        assert!(!legal_topic("explorer:"));
        assert!(!legal_topic("workspace-diff:3"));
        assert!(!legal_topic("ai:turn"));
    }

    #[test]
    fn confinement_rejects_escape_and_parent() {
        let root = std::env::temp_dir();
        let root_s = root.to_string_lossy().into_owned();
        let inside = root.join("sub");
        assert!(confine(&root_s, &root, inside.to_str().unwrap()).is_ok());
        assert!(confine(&root_s, &root, "/etc/passwd").is_err());
        assert!(confine(&root_s, &root, "../escape").is_err());
        assert!(confine(&root_s, &root, "relative").is_err());
    }

    #[test]
    fn base_parses_decimal_string_rev() {
        let (boot, rev) = parse_base(&serde_json::json!({"bootId":"B","rev":"12"})).unwrap();
        assert_eq!(boot, "B");
        assert_eq!(rev, 12);
        assert!(parse_base(&serde_json::json!({"bootId":"B","rev":"x"})).is_err());
    }
}
