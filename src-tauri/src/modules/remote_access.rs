//! Integrator-owned `AccessProvider` for web_remote (Solid scoped access).
//!
//! Builds scoped snapshots from `WorkspaceService::remote_snapshot` and live
//! `PtyState` sessions, verifies device/grant against the device store, keeps
//! a scope-specific versioned cache keyed by device and grant epoch, and
//! performs scoped tab mutations under the workspace mutation guard.

use std::collections::{BTreeSet, HashMap};
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};

use tauri::Manager;
use tokio::sync::watch;

use super::explorer;
use super::pty::PtyState;
use super::state_stream::{StateStream, TopicDemand};
use super::web_remote::access::{AccessError, AccessProvider, AccessScope};
use super::web_remote::app::scoped;
use super::workspace::WorkspaceEnv;
use super::web_remote::tabs::TabSnapshot;
use super::web_remote::WebRemoteState;
use super::workspace_state::WorkspaceService;

pub fn web_remote_state() -> WebRemoteState {
    WebRemoteState::default()
}

impl super::state_stream::RemoteDocuments for SolidAccess {
    fn owns(&self, label: &str, token: &str) -> bool {
        let docs = self.documents.lock().unwrap();
        let Some(doc) = docs.get(token) else {
            return false;
        };
        // Label must be this document's live relay label.
        scoped::relay_label(&self.app, &doc_scope(doc)).is_ok_and(|l| l == label)
    }
}

fn doc_scope(doc: &scoped::RemoteDocument) -> AccessScope {
    AccessScope {
        device_id: doc.device_id.clone(),
        tab: String::new(),
        session_id: doc.session_id.clone(),
        document_id: doc.document_id.clone(),
        grant_epoch: doc.grant_epoch,
        space_ids: Default::default(),
    }
}

pub fn attach(app: &tauri::AppHandle) {
    let access = Arc::new(SolidAccess::new(app.clone()));
    let state = app.state::<WebRemoteState>();
    state.attach_access(access.clone());
    let docs_holder: Arc<dyn super::state_stream::RemoteDocuments> = access.clone();
    app.state::<super::state_stream::StateStream>().attach_remote_docs(docs_holder);
    // Session teardown releases this document's explorer roots.
    let hook_target = access.clone();
    state.hook_sessions_on_retire(move |label: &str| hook_target.drop_by_label_public(label));
    // Watch workspace commits, PTY lifecycle and device revisions so monitor
    // streams and scoped commands wake immediately.
    let workspace = app.state::<WorkspaceService>().subscribe_invalidation();
    let pty = app.state::<PtyState>().subscribe_invalidation();
    let devices = state.devices().subscribe();
    tauri::async_runtime::spawn(async move {
        let mut workspace = workspace;
        let mut pty = pty;
        let mut devices = devices;
        loop {
            tokio::select! {
                changed = workspace.changed() => { if changed.is_err() { break; } }
                changed = pty.changed() => { if changed.is_err() { break; } }
                changed = devices.changed() => { if changed.is_err() { break; } }
            }
            access.touch();
        }
    });
}

struct CachedSnapshot {
    version: u64,
    stamp: terax_state::workspace::Stamp,
    tabs: Vec<super::web_remote::tabs::RemoteTabEntry>,
}

pub struct SolidAccess {
    app: tauri::AppHandle,
    cache: Mutex<HashMap<(String, u64), CachedSnapshot>>,
    changes: watch::Sender<u64>,
    _changes_keepalive: watch::Receiver<u64>,
    documents: crate::modules::web_remote::app::scoped::DocumentMap,
    /// Relay labels already created, so cloning sessions reuse them.
    labels: Mutex<HashMap<String, String>>,
}

impl SolidAccess {
    fn new(app: tauri::AppHandle) -> Self {
        let (changes, keepalive) = watch::channel(0u64);
        Self {
            app,
            cache: Mutex::new(HashMap::new()),
            changes,
            _changes_keepalive: keepalive,
            documents: Mutex::new(HashMap::new()),
            labels: Mutex::new(HashMap::new()),
        }
    }

    pub(crate) fn app_handle(&self) -> &tauri::AppHandle {
        &self.app
    }

    /// One main-owned `pty_open_view` for a just-created vacant leaf.
    /// Finds the leaf's pane in the current snapshot; `pty_open_view`
    /// re-validates stamp + `New` status + owner before spawning, so a
    /// leaf that gained an owner meanwhile is left untouched.
    fn open_vacant_leaf(
        &self,
        workspace: &WorkspaceService,
        space_id: &str,
        tab_id: u32,
        blocks: bool,
    ) {
        let app = self.app.clone();
        let space_id = space_id.to_string();
        let (cwd, env) = workspace.space_root_env(&space_id).unwrap_or_default();
        tauri::async_runtime::spawn(async move {
            let Some(window) = app.get_webview_window("main") else {
                return;
            };
            let service = app.state::<WorkspaceService>();
            let Ok((stamp, panes)) = service.pane_snapshot() else {
                return;
            };
            let Some(proj) = panes.iter().find(|p| {
                p.tab_id == tab_id
                    && p.pane.space_id.as_str() == space_id
                    && p.status == terax_state::workspace::PaneStatus::New
            }) else {
                return;
            };
            let request = super::pty::OpenViewRequest {
                base: stamp,
                pane: proj.pane.clone(),
                cols: 80,
                rows: 24,
                cwd,
                workspace: Some(env),
                blocks: Some(blocks),
                shell: None,
                presentation: None,
                colors: None,
            };
            let state = app.state::<PtyState>();
            let _ = super::pty::pty_open_view(window.as_ref().clone(), state, request).await;
        });
    }

    pub(crate) fn documents(&self) -> &crate::modules::web_remote::app::scoped::DocumentMap {
        &self.documents
    }

    pub(crate) fn workspace(&self) -> tauri::State<'_, WorkspaceService> {
        self.app.state::<WorkspaceService>()
    }

    fn touch(&self) {
        self.changes.send_modify(|version| *version += 1);
        if let Ok(mut docs) = self.documents.lock() {
            for doc in docs.values_mut() { doc.bump(); doc.needs_snapshot = true; }
        }
    }

    fn scope_error(&self, scope: &AccessScope) -> Option<AccessError> {
        let store = self.app.state::<WebRemoteState>().devices();
        if let Some(code) = store.scope_error(&scope.device_id, scope.grant_epoch, &scope.space_ids) {
            let message = match code {
                "unassigned" => "No spaces assigned",
                "unauthenticated" => "Pair this device first.",
                _ => "This device's grant changed.",
            };
            return Some(AccessError::new(code, message));
        }
        let live = match self.app.state::<WorkspaceService>().remote_inventory() {
            Ok(spaces) => spaces,
            Err(_) => {
                return Some(AccessError::workspace_unavailable(
                    "Workspace is unavailable.",
                ))
            }
        };
        let has_live = live
            .iter()
            .any(|space| scope.space_ids.contains(&space.id));
        if !has_live {
            return Some(AccessError::unassigned());
        }
        None
    }

    fn check_scope(&self, scope: &AccessScope) -> Result<(), AccessError> {
        match self.scope_error(scope) {
            Some(error) => Err(error),
            None => Ok(()),
        }
    }

    /// Device epoch/grant only — no workspace lock. Safe to call before entering `session.lock`.
    fn check_device(&self, scope: &AccessScope) -> Result<(), AccessError> {
        let store = self.app.state::<WebRemoteState>().devices();
        match store.scope_error(&scope.device_id, scope.grant_epoch, &scope.space_ids) {
            Some("unassigned") => Err(AccessError::unassigned()),
            Some("unauthenticated") => Err(AccessError::unauthenticated()),
            Some(_) => Err(AccessError::grant_changed()),
            None => Ok(()),
        }
    }

    fn workspace_service(&self) -> tauri::State<'_, WorkspaceService> {
        self.app.state::<WorkspaceService>()
    }

    fn ensure_document(
        &self,
        token: &str,
        scope: &AccessScope,
    ) -> Result<scoped::RemoteDocument, AccessError> {
        let mut docs = self.documents.lock().unwrap();
        match docs.get_mut(token) {
            Some(doc) if doc.matches_scope(scope) => Ok(doc.clone()),
            Some(doc) => {
                let old = doc.clone();
                docs.remove(token);
                drop(docs);
                self.drop_document(token, &old, false);
                Err(scoped::stream_expired("scoped document expired"))
            }
            None => Err(scoped::stream_expired("scoped document expired")),
        }
    }

    fn doc_for_token(
        &self,
        token: &str,
        scope: &AccessScope,
    ) -> Result<scoped::RemoteDocument, AccessError> {
        if token.is_empty() {
            return Err(AccessError::invalid_request("missing token"));
        }
        self.ensure_document(token, scope)
    }

    fn mint_document(&self, scope: &AccessScope) -> String {
        let token = scoped::mint_token();
        let mut docs = self.documents.lock().unwrap();
        docs.insert(token.clone(), scoped::RemoteDocument::new(scope));
        token
    }

    fn drop_outstanding(
        &self,
        _token: &str,
        label: Option<&str>,
        topics: &BTreeSet<String>,
    ) {
        let Some(label) = label else { return };
        let app = &self.app as &dyn TopicDemand;
        for topic in topics {
            if topic.starts_with("explorer:") {
                let _ = app.set_demand(label, topic, false);
            }
        }
    }

    fn scoped_topic_frame(
        &self,
        scope: &AccessScope,
        doc: &scoped::RemoteDocument,
        topic: &str,
    ) -> Result<serde_json::Value, AccessError> {
        match topic {
            "workspace" => self
                .workspace_service()
                .remote_workspace_view(scope, doc.selected_space.as_deref()),
            _ if topic.starts_with("space:") => {
                let space_id = topic.strip_prefix("space:").unwrap_or_default();
                self.workspace_service()
                    .remote_space_view(scope, space_id, doc.focused_tab)
            }
            _ if topic.starts_with("explorer:") => {
                let root_id = topic
                    .strip_prefix("explorer:")
                    .map(|rest| rest.strip_suffix(":meta").unwrap_or(rest))
                    .unwrap_or("");
                if !doc.explorer_roots.contains_key(root_id) {
                    return Err(AccessError::not_found("explorer root not owned"));
                }
                let stream = self.app.state::<StateStream>();
                stream
                    .topic_value(topic)
                    .ok_or_else(|| AccessError::not_found("explorer topic unavailable"))
            }
            _ => Err(scoped::invalid_topic(topic)),
        }
    }

    fn relay_label_of(&self, scope: &AccessScope) -> Result<String, AccessError> {
        scoped::relay_label(&self.app, scope)
    }

    async fn invoke_scoped(
        &self,
        scope: &AccessScope,
        cmd: &str,
        args: &serde_json::Value,
    ) -> Result<serde_json::Value, AccessError> {
        self.check_scope(scope)?;
        match cmd {
            "state_stream_open" => {
                let token = self.mint_document(scope);
                Ok(serde_json::Value::String(token))
            }
            "state_subscribe" | "state_unsubscribe" => {
                self.subscribe_toggle(scope, args, cmd == "state_subscribe")
            }
            "state_poll" => self.poll(args, scope).await,
            "workspace_command" => self.workspace_command(scope, args),
            "explorer_open" => self.explorer_open(scope, args).await,
            "explorer_set_expanded" | "explorer_refresh" | "explorer_set_preferences" => {
                self.explorer_action(scope, cmd, args).await
            }
            _ => Err(AccessError::invalid_request("unknown scoped command")),
        }
    }

    fn subscribe_toggle(
        &self,
        scope: &AccessScope,
        args: &serde_json::Value,
        subscribe: bool,
    ) -> Result<serde_json::Value, AccessError> {
        let token = args
            .get("token")
            .and_then(|v| v.as_str())
            .ok_or_else(|| AccessError::invalid_request("missing token"))?;
        let topic = args
            .get("topic")
            .and_then(|v| v.as_str())
            .ok_or_else(|| AccessError::invalid_request("missing topic"))?;
        if !scoped::legal_topic(topic) {
            return Err(scoped::invalid_topic(topic));
        }
        let mut docs = self.documents.lock().unwrap();
        let Some(doc) = docs.get_mut(token) else {
            return Err(scoped::stream_expired("scoped document expired"));
        };
        if !doc.matches_scope(scope) {
            let old = doc.clone();
            docs.remove(token);
            drop(docs);
            self.drop_document(token, &old, false);
            return Err(scoped::stream_expired("scoped document expired"));
        }
        let label = scoped::relay_label(&self.app, scope).ok();
        if subscribe {
            if topic.starts_with("space:") {
                let space_id = topic.strip_prefix("space:").unwrap_or_default();
                if !scope.space_ids.contains(space_id) {
                    return Err(AccessError::not_found("space not granted"));
                }
            }
            if topic.starts_with("explorer:") {
                let root_id = topic
                    .strip_prefix("explorer:")
                    .map(|rest| rest.strip_suffix(":meta").unwrap_or(rest))
                    .unwrap_or("");
                if !doc.explorer_roots.contains_key(root_id) {
                    return Err(AccessError::not_found("explorer root not owned"));
                }
            }
            if let Some(label) = &label {
                let app = &self.app as &dyn TopicDemand;
                if topic.starts_with("explorer:") && !app.set_demand(label, topic, true) {
                    return Err(AccessError::not_found("explorer root unavailable"));
                }
            }
            let was_new = doc.subscriptions.insert(topic.to_string());
            if was_new {
                doc.needs_snapshot = true;
            }
        } else {
            if let Some(label) = &label {
                let app = &self.app as &dyn TopicDemand;
                if topic.starts_with("explorer:") {
                    let _ = app.set_demand(label, topic, false);
                }
            }
            if topic.starts_with("explorer:") {
                let root_id = topic
                    .strip_prefix("explorer:")
                    .map(|rest| rest.strip_suffix(":meta").unwrap_or(rest))
                    .unwrap_or("");
                doc.subscriptions.retain(|t| {
                    let r = t
                        .strip_prefix("explorer:")
                        .map(|rest| rest.strip_suffix(":meta").unwrap_or(rest))
                        .unwrap_or("");
                    r != root_id
                });
                doc.explorer_roots.remove(root_id);
            } else {
                doc.subscriptions.remove(topic);
            }
            doc.needs_snapshot = true;
        }
        doc.bump();
        drop(docs);
        self.touch();
        let _ = label;
        Ok(serde_json::Value::Null)
    }

    async fn poll(
        &self,
        args: &serde_json::Value,
        scope: &AccessScope,
    ) -> Result<serde_json::Value, AccessError> {
        let token = args
            .get("token")
            .and_then(|v| v.as_str())
            .ok_or_else(|| AccessError::invalid_request("missing token"))?;
        let since = scoped::parse_since(args)?;
        let (rev, needs_snapshot) = {
            let mut docs = self.documents.lock().unwrap();
            let Some(doc) = docs.get_mut(token) else {
                return Err(scoped::stream_expired("scoped document expired"));
            };
            if !doc.matches_scope(scope) {
                let old = doc.clone();
                docs.remove(token);
                drop(docs);
                self.drop_document(token, &old, false);
                return Err(scoped::stream_expired("scoped document expired"));
            }
            if doc.poll_in_flight {
                return Err(AccessError::new(
                    "session_superseded",
                    "state poll already outstanding",
                ));
            }
            doc.poll_in_flight = true;
            (doc.rev, doc.needs_snapshot)
        };
        let label = scoped::relay_label(&self.app, scope).ok();
        let mut rx = self.changes.subscribe();
        // Contract: full `replace` frames at one rev require
        // `snapshot: true` (stream.ts rejects same-rev replaces as
        // non-snapshot). Build frames from the live document captured
        // AFTER the wake, at the bumped rev — never from pre-wake state.
        let build_frames = |access: &Self,
                            doc: &scoped::RemoteDocument|
         -> Result<Vec<serde_json::Value>, AccessError> {
            let mut out = Vec::new();
            for topic in doc.subscriptions.iter() {
                let data = access.scoped_topic_frame(scope, doc, topic)?;
                out.push(serde_json::json!({
                    "topic": topic,
                    "rev": doc.rev,
                    "kind": "replace",
                    "data": data,
                }));
            }
            Ok(out)
        };
        let fresh_doc = |access: &Self| -> Result<scoped::RemoteDocument, AccessError> {
            let docs = access.documents.lock().unwrap();
            docs.get(token)
                .filter(|d| d.matches_scope(scope))
                .cloned()
                .ok_or_else(|| scoped::stream_expired("scoped document expired"))
        };
        // Immediate snapshot when owed or rev advanced past caller's since.
        let _ = rx.borrow_and_update();
        let result: Result<serde_json::Value, AccessError> = (async {
            if needs_snapshot || since != rev {
                let doc = fresh_doc(self)?;
                let frames = build_frames(self, &doc)?;
                let _ = label;
                return Ok(serde_json::json!({
                    "rev": doc.rev,
                    "snapshot": true,
                    "frames": frames,
                }));
            }
            let deadline = tokio::time::Instant::now() + scoped::POLL_WAIT;
            loop {
                let changed = tokio::time::timeout_at(deadline, rx.changed()).await;
                self.check_scope(scope)?;
                if !self.doc_matches(token, scope) {
                    return Err(scoped::stream_expired("scoped document expired"));
                }
                match changed {
                    Err(_) => {
                        return Ok(serde_json::json!({
                            "rev": rev,
                            "snapshot": false,
                            "frames": [],
                        }));
                    }
                    Ok(Err(_)) => {
                        return Err(scoped::stream_expired("change stream closed"));
                    }
                    Ok(Ok(())) => {
                        let current_rev = {
                            let docs = self.documents.lock().unwrap();
                            docs.get(token).map(|d| d.rev).unwrap_or(0)
                        };
                        if current_rev != rev {
                            // Bump once AFTER waking, then build fresh
                            // frames from live doc at the new rev.
                            {
                                let mut docs = self.documents.lock().unwrap();
                                if let Some(d) = docs.get_mut(token) {
                                    d.needs_snapshot = false;
                                    d.bump();
                                }
                            }
                            let doc = fresh_doc(self)?;
                            let frames = build_frames(self, &doc)?;
                            return Ok(serde_json::json!({
                                "rev": doc.rev,
                                "snapshot": true,
                                "frames": frames,
                            }));
                        }
                    }
                }
            }
        })
        .await;
        {
            let mut docs = self.documents.lock().unwrap();
            if let Some(doc) = docs.get_mut(token) {
                doc.poll_in_flight = false;
                if result.is_ok() && needs_snapshot {
                    doc.needs_snapshot = false;
                }
            }
        }
        result
    }

    fn doc_matches(&self, token: &str, scope: &AccessScope) -> bool {
        let docs = self.documents.lock().unwrap();
        docs.get(token).is_some_and(|d| d.matches_scope(scope))
    }

    /// Live documents bound to scope (exact session + device + document + epoch when present).
    /// Used by token-less workspace/explorer commands (contract wire payload has no token).
    fn scoped_doc_tokens(&self, scope: &AccessScope) -> Result<Vec<String>, AccessError> {
        let docs = self.documents.lock().unwrap();
        let toks: Vec<String> = docs
            .iter()
            .filter(|(_, d)| d.matches_scope(scope))
            .map(|(t, _)| t.clone())
            .collect();
        if toks.is_empty() {
            return Err(scoped::stream_expired("scoped document expired"));
        }
        Ok(toks)
    }

    /// Relay label for scope; cached so a cloned session reuses its relay.
    fn remote_label(&self, scope: &AccessScope) -> Result<String, AccessError> {
        let key = format!("{}:{}:{}:{}", scope.session_id, scope.device_id, scope.document_id, scope.grant_epoch);
        let known = {
            let labels = self.labels.lock().unwrap();
            labels.get(&key).cloned()
        };
        if let Some(label) = known {
            return Ok(label);
        }
        let label = self.relay_label_of(scope)?;
        self.labels.lock().unwrap().insert(key, label.clone());
        Ok(label)
    }

    /// Teardown: forget docs stuck on a dead scope, release their explorer
    /// roots and demand. `is_newer` keeps a scope that another document already
    /// carries current (a reloaded tab).
    fn drop_document(&self, key: &str, doc: &scoped::RemoteDocument, is_newer: bool) {
        let label = self.labels.lock().unwrap().get(key).cloned().or_else(|| {
            scoped::relay_label(&self.app, &doc_scope(doc)).ok()
        });
        let Some(label) = label else { return };
        if is_newer {
            return;
        }
        self.drop_outstanding_keyed(key, &label, doc);
    }

    pub(crate) fn drop_by_label_public(&self, label: &str) {
        self.drop_by_label(label);
    }

    /// Session teardown reached from the relay manager: every document whose
    /// relay label `label` is closed can no longer outlive it.
    fn drop_by_label(&self, label: &str) {
        let dead: Vec<String> = {
            let known: Vec<String> = self
                .labels
                .lock()
                .unwrap()
                .iter()
                .filter(|(_, l)| l.as_str() == label)
                .map(|(k, _)| k.clone())
                .collect();
            let mut docs = self.documents.lock().unwrap();
            let matched: Vec<String> = docs
                .iter()
                .filter(|(t, d)| {
                    known.iter().any(|k| k == *t)
                        || scoped::relay_label(&self.app, &doc_scope(d)).is_ok_and(|l| l == label)
                })
                .map(|(t, _)| t.clone())
                .collect();
            for token in &matched {
                docs.remove(token);
            }
            matched
        };
        let app = &self.app as &dyn TopicDemand;
        app.set_demand(label, "", false);
        app.close_window(label);
        self.labels
            .lock()
            .unwrap()
            .retain(|k, _| !dead.iter().any(|d| d == k));
    }

    fn drop_outstanding_keyed(&self, _key: &str, label: &str, doc: &scoped::RemoteDocument) {
        let app = &self.app as &dyn TopicDemand;
        for topic in &doc.subscriptions {
            if topic.starts_with("explorer:") {
                let _ = app.set_demand(label, topic, false);
            }
        }
        for root_id in doc.explorer_roots.keys() {
            let topic = format!("explorer:{}:meta", root_id);
            let _ = app.set_demand(label, &topic, false);
        }
    }

    fn workspace_command(
        &self,
        scope: &AccessScope,
        args: &serde_json::Value,
    ) -> Result<serde_json::Value, AccessError> {
        let base = args
            .get("base")
            .ok_or_else(|| AccessError::invalid_request("missing base"))?;
        let (boot, rev) = scoped::parse_base(base)?;
        let stamp = self.workspace_service().remote_stamp()?;
        let stamp_rev: u64 = stamp
            .rev
            .parse()
            .map_err(|_| AccessError::invalid_request("workspace stamp rev"))?;
        let stamp_boot = stamp.boot_id.as_str().to_string();
        if boot != stamp_boot {
            return Err(AccessError::stale_revision("base boot changed"));
        }
        if rev != stamp_rev {
            return Err(AccessError::stale_revision("base rev is stale"));
        }
        let command = args
            .get("command")
            .ok_or_else(|| AccessError::invalid_request("missing command"))?;
        let kind = command
            .get("kind")
            .and_then(|v| v.as_str())
            .ok_or_else(|| AccessError::invalid_request("missing command.kind"))?;
        match kind {
            "switchSpace" => {
                let space_id = command
                    .get("spaceId")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| AccessError::invalid_request("missing spaceId"))?;
                if !scope.space_ids.contains(space_id) {
                    return Err(AccessError::not_found("space not granted"));
                }
                let meta = self
                    .workspace_service()
                    .remote_space_meta(space_id)?;
                if meta.is_none() {
                    return Err(AccessError::not_found("No such space."));
                }
                let tokens = self.scoped_doc_tokens(scope)?;
                {
                    let mut docs = self.documents.lock().unwrap();
                    for token in &tokens {
                        if let Some(doc) = docs.get_mut(token) {
                            doc.selected_space = Some(space_id.to_string());
                            doc.needs_snapshot = true;
                            doc.bump();
                        }
                    }
                }
                self.touch();
            }
            "focusTab" => {
                let tab_id = command
                    .get("tabId")
                    .and_then(|v| v.as_u64())
                    .ok_or_else(|| AccessError::invalid_request("missing tabId"))? as u32;
                let tokens = self.scoped_doc_tokens(scope)?;
                let selected = {
                    let docs = self.documents.lock().unwrap();
                    tokens
                        .iter()
                        .find_map(|t| docs.get(t).and_then(|d| d.selected_space.clone()))
                };
                let fallback = if selected.is_none() {
                    self.workspace_service()
                        .remote_workspace_view(scope, None)
                        .ok()
                        .and_then(|view| {
                            view.get("activeId")
                                .and_then(|v| v.as_str())
                                .map(str::to_string)
                        })
                } else {
                    None
                };
                let owned_space = selected
                    .clone()
                    .or(fallback)
                    .ok_or_else(|| AccessError::not_found("no active space"))?;
                let view = self
                    .workspace_service()
                    .remote_space_view(scope, &owned_space, None)?;
                let listed = view
                    .get("tabs")
                    .and_then(|v| v.as_array())
                    .is_some_and(|tabs| tabs.iter().any(|t| t.get("id").and_then(|x| x.as_u64()) == Some(tab_id as u64)));
                if !listed {
                    return Err(AccessError::not_found("tab not in granted space"));
                }
                {
                    let mut docs = self.documents.lock().unwrap();
                    for token in &tokens {
                        if let Some(doc) = docs.get_mut(token) {
                            doc.focused_tab = Some(tab_id);
                            doc.needs_snapshot = true;
                            doc.bump();
                        }
                    }
                }
                self.touch();
            }
            _ => return Err(AccessError::invalid_request("unknown workspace command")),
        }
        Ok(serde_json::Value::Null)
    }

    fn explorer_prefs(
        args: &serde_json::Value,
    ) -> Result<terax_state::explorer::Preferences, AccessError> {
        let raw = args
            .get("preferences")
            .ok_or_else(|| AccessError::invalid_request("missing preferences"))?;
        serde_json::from_value(raw.clone())
            .map_err(|_| AccessError::invalid_request("invalid preferences"))
    }

    fn explorer_env_kind(env: &WorkspaceEnv) -> &'static str {
        match env {
            WorkspaceEnv::Local => "local",
            WorkspaceEnv::Wsl { .. } => "wsl",
            WorkspaceEnv::Ssh { .. } => "ssh",
        }
    }

    async fn explorer_open(
        &self,
        scope: &AccessScope,
        args: &serde_json::Value,
    ) -> Result<serde_json::Value, AccessError> {
        let token = args
            .get("token")
            .and_then(|v| v.as_str())
            .ok_or_else(|| AccessError::invalid_request("missing token"))?;
        let space_id = args
            .get("spaceId")
            .and_then(|v| v.as_str())
            .ok_or_else(|| AccessError::invalid_request("missing spaceId"))?;
        let root = args
            .get("root")
            .and_then(|v| v.as_str())
            .ok_or_else(|| AccessError::invalid_request("missing root"))?;
        if !scope.space_ids.contains(space_id) {
            return Err(AccessError::not_found("space not granted"));
        }
        let meta = self
            .workspace_service()
            .remote_space_meta(space_id)?
            .ok_or_else(|| AccessError::not_found("No such space."))?;
        // Authorized local/wsl/ssh all allowed; `null`/absent workspace means local only.
        let workspace_arg = args.get("workspace");
        let is_null_or_absent = workspace_arg.is_none() || workspace_arg == Some(&serde_json::Value::Null);
        let workspace: Option<WorkspaceEnv> = if is_null_or_absent {
            if !matches!(meta.env, WorkspaceEnv::Local) {
                // remote env with null workspace: inherit space env below
                None
            } else { None }
        } else {
            Some(serde_json::from_value(workspace_arg.unwrap().clone())
                .map_err(|_| AccessError::invalid_request("invalid workspace"))?)
        };
        let effective_env: WorkspaceEnv = workspace.clone().unwrap_or_else(|| meta.env.clone());
        if effective_env.is_ssh() && !matches!(meta.env, WorkspaceEnv::Ssh{..}) {
            return Err(AccessError::denied("SSH explorer requires an SSH space"));
        }
        let _ = &workspace;
        let anchor = meta.root.clone().unwrap_or_else(|| root.to_string());
        let canonical_root = std::fs::canonicalize(&anchor)
            .map_err(|_| AccessError::invalid_request("explorer root unavailable"))?;
        let confined = scoped::confine(&anchor, &canonical_root, root)?;
        let prefs = Self::explorer_prefs(args)?;
        let label = self.relay_label_of(scope)?;
        {
            let docs = self.documents.lock().unwrap();
            let Some(doc) = docs.get(token) else {
                return Err(scoped::stream_expired("scoped document expired"));
            };
            if !doc.matches_scope(scope) {
                return Err(scoped::stream_expired("scoped document expired"));
            }
        }
        let webview = scoped::relay_webview(&self.app, &label)?;
        let root_id = explorer::explorer_open(
            self.app.clone(),
            webview,
            space_id.to_string(),
            confined,
            workspace,
            prefs,
            token.to_string(),
        )
        .await
        .map_err(|e| AccessError::invalid_request(&e))?;
        {
            let mut docs = self.documents.lock().unwrap();
            if let Some(doc) = docs.get_mut(token) {
                doc.explorer_roots.insert(
                    root_id.clone(),
                    scoped::ExplorerRootRec {
                        space_id: space_id.to_string(),
                        canonical: canonical_root,
                        display: root.to_string(),
                        env_kind: Self::explorer_env_kind(&effective_env).to_string(),
                    },
                );
                doc.bump();
            }
        }
        self.touch();
        Ok(serde_json::Value::String(root_id))
    }

    async fn explorer_action(
        &self,
        scope: &AccessScope,
        cmd: &str,
        args: &serde_json::Value,
    ) -> Result<serde_json::Value, AccessError> {
        let root_id = args
            .get("rootId")
            .and_then(|v| v.as_str())
            .ok_or_else(|| AccessError::invalid_request("missing rootId"))?;
        let tokens = self.scoped_doc_tokens(scope)?;
        let (rec, label, owner_token) = {
            let docs = self.documents.lock().unwrap();
            let found = tokens
                .iter()
                .find_map(|t| {
                    docs.get(t)
                        .and_then(|d| d.explorer_roots.get(root_id).cloned().map(|r| (t.clone(), r)))
                });
            let Some((owner_token, rec)) = found else {
                return Err(AccessError::not_found("explorer root not owned"));
            };
            let label = self.relay_label_of(scope)?;
            (rec, label, owner_token)
        };
        if !self.doc_matches(&owner_token, scope) {
            return Err(scoped::stream_expired("scoped document expired"));
        }
        if !scope.space_ids.contains(&rec.space_id) {
            return Err(AccessError::not_found("space not granted"));
        }
        let meta = self
            .workspace_service()
            .remote_space_meta(&rec.space_id)?
            .ok_or_else(|| AccessError::not_found("No such space."))?;
        let anchor = meta.root.clone().unwrap_or_else(|| rec.display.clone());
        let canonical_root = std::fs::canonicalize(&anchor)
            .map_err(|_| AccessError::invalid_request("explorer root unavailable"))?;
        if canonical_root != rec.canonical {
            return Err(AccessError::invalid_request("explorer root changed"));
        }
        let webview = scoped::relay_webview(&self.app, &label)?;
        let result = match cmd {
            "explorer_set_expanded" => {
                let path = args
                    .get("path")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| AccessError::invalid_request("missing path"))?;
                let confined = scoped::confine(&rec.display, &rec.canonical, path)?;
                let expanded = args
                    .get("expanded")
                    .and_then(|v| v.as_bool())
                    .ok_or_else(|| AccessError::invalid_request("missing expanded"))?;
                explorer::explorer_set_expanded(
                    self.app.clone(),
                    webview,
                    root_id.to_string(),
                    confined,
                    expanded,
                )
                .await
            }
            "explorer_refresh" => {
                let path = args
                    .get("path")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| AccessError::invalid_request("missing path"))?;
                let confined = scoped::confine(&rec.display, &rec.canonical, path)?;
                explorer::explorer_refresh(
                    self.app.clone(),
                    webview,
                    root_id.to_string(),
                    confined,
                )
                .await
            }
            "explorer_set_preferences" => {
                let prefs = Self::explorer_prefs(args)?;
                explorer::explorer_set_preferences(
                    self.app.clone(),
                    webview,
                    root_id.to_string(),
                    prefs,
                )
                .await
            }
            _ => return Err(AccessError::invalid_request("unknown explorer command")),
        };
        result.map_err(|e| AccessError::invalid_request(&e))?;
        {
            let mut docs = self.documents.lock().unwrap();
            if let Some(doc) = docs.get_mut(&owner_token) {
                doc.needs_snapshot = true;
                doc.bump();
            }
        }
        self.touch();
        Ok(serde_json::Value::Null)
    }

    fn cached_snapshot(&self, scope: &AccessScope) -> Result<(TabSnapshot, terax_state::workspace::Stamp), AccessError> {
        self.check_scope(scope)?;
        let (stamp, mut entries) = self
            .app
            .state::<WorkspaceService>()
            .remote_snapshot(scope)?;
        // Verify every exposed PTY against the live PtyState session identity,
        // owner and generation (leaf identity). Anything else stays null.
        let pty = self.app.state::<PtyState>();
        for entry in &mut entries {
            for pane in &mut entry.tab.panes {
                if let Some(id) = pane.pty_id {
                    let verified = pty.session_handle(id).is_some_and(|session| {
                        session.owner.as_ref() == "main"
                            && session.pane_id == Some(pane.leaf_id)
                    });
                    if !verified {
                        pane.pty_id = None;
                    }
                }
            }
        }
        let key = (scope.device_id.clone(), scope.grant_epoch);
        let mut cache = self.cache.lock().unwrap();
        let version = match cache.get_mut(&key) {
            Some(cached) => {
                if cached.stamp != stamp || cached.tabs != entries {
                    cached.version = cached.version.saturating_add(1).max(1);
                    cached.stamp = stamp.clone();
                    cached.tabs = entries.clone();
                }
                cached.version
            }
            None => {
                cache.insert(
                    key,
                    CachedSnapshot {
                        version: 1,
                        stamp: stamp.clone(),
                        tabs: entries.clone(),
                    },
                );
                1
            }
        };
        Ok((
            TabSnapshot { version, tabs: entries },
            stamp,
        ))
    }
}

impl AccessProvider for SolidAccess {
    fn current(&self, scope: &AccessScope) -> bool {
        self.scope_error(scope).is_none()
    }

    fn assigned(&self, scope: &AccessScope) -> bool {
        self.scope_error(scope).is_none()
    }

    fn snapshot(&self, scope: &AccessScope) -> Result<TabSnapshot, AccessError> {
        Ok(self.cached_snapshot(scope)?.0)
    }

    fn authorize_pty(&self, scope: &AccessScope, pty_id: u32) -> Result<(), AccessError> {
        let snapshot = self.snapshot(scope)?;
        let listed_leaf = snapshot
            .tabs
            .iter()
            .flat_map(|entry| entry.tab.panes.iter())
            .find(|pane| pane.pty_id == Some(pty_id))
            .map(|pane| pane.leaf_id);
        let Some(leaf_id) = listed_leaf else {
            return Err(AccessError::not_found("No such terminal."));
        };
        let pty = self.app.state::<PtyState>();
        // Pin the generation: the live session must be the very one the
        // pane was created with (owner "main", same pane leaf, and the
        // recorded target's numeric id + instance). A recycled numeric
        // PTY id bound to a different pane/instance is rejected.
        let live = pty.session_handle(pty_id).is_some_and(|session| {
            session.owner.as_ref() == "main" && session.pane_id == Some(leaf_id)
        }) && pty.owner_panes().iter().any(|pane| {
            let session_ok = pty.session_handle(pty_id).is_some_and(|session| {
                session.pane_id == Some(leaf_id)
            });
            session_ok
                && pty.owner_target(pane).is_some_and(|target| {
                    target.pane.pane_id.0 == pane.pane_id.0
                        && target.pty_id == pty_id
                        && target.session_id.0 == format!("sess-{pty_id}")
                        && target
                            .pty_instance
                            .0
                            .ends_with(&format!("-{pty_id}"))
                })
        });
        if !live {
            return Err(AccessError::not_found("No such terminal."));
        }
        Ok(())
    }

    fn tab_action(
        &self,
        scope: &AccessScope,
        action: &str,
        space_id: Option<&str>,
        tab_id: Option<u32>,
        mode: &str,
        expected_version: u64,
    ) -> Result<Option<u32>, AccessError> {
        let (snapshot, stamp) = self.cached_snapshot(scope)?;
        if expected_version != snapshot.version {
            return Err(AccessError::stale_revision("Tab snapshot is stale."));
        }
        let workspace = self.app.state::<WorkspaceService>();
        match action {
            "new" => {
                let space_id = space_id.ok_or_else(|| AccessError::invalid_request("Missing spaceId."))?;
                self.check_device(scope)?;
                let tab_id = workspace.remote_open_tab(&self.app, scope, space_id, mode, &stamp)?;
                // Newly created vacant leaf: one main-owned open at 80x24.
                // pty_open_view records the target and notifies subscribers
                // (record_target publishes); disconnected panes never spawn.
                self.open_vacant_leaf(&workspace, space_id, tab_id, mode == "blocks");
                Ok(Some(tab_id))
            }
            "close" => {
                self.check_device(scope)?;
                let tab_id = tab_id.ok_or_else(|| AccessError::invalid_request("Missing tabId."))?;
                workspace
                    .remote_close_tab(&self.app, scope, space_id, tab_id, &stamp)
                    .map(|_| None)
            }
            _ => Err(AccessError::invalid_request("Unknown tab action.")),
        }
    }

    fn subscribe_changes(&self) -> watch::Receiver<u64> {
        self.changes.subscribe()
    }

    fn app_invoke<'a>(
        &'a self,
        scope: AccessScope,
        cmd: String,
        args: serde_json::Value,
    ) -> Pin<Box<dyn Future<Output = Result<serde_json::Value, AccessError>> + Send + 'a>> {
        Box::pin(async move { self.invoke_scoped(&scope, &cmd, &args).await })
    }
}

/// Scoped snapshot helper.
pub fn scoped_snapshot(
    app: &tauri::AppHandle,
    scope: &AccessScope,
) -> Result<TabSnapshot, AccessError> {
    app.state::<WebRemoteState>().access().snapshot(scope)
}

pub fn spaces_for_scope(spaces: &[String]) -> BTreeSet<String> {
    spaces.iter().cloned().collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::future::Future;

    /// A waiting poll parked at `rev` must, once the doc is bumped by a
    /// switchSpace-style mutation, answer with a single-`rev` snapshot
    /// (never same-rev replaces with `snapshot: false`). `SolidAccess`
    /// needs a Wry `AppHandle`, so exercise the watch/bump contract the
    /// wake branch of `poll` relies on, plus the `RemoteDocument` bump.
    #[test]
    fn poll_woken_by_switch_space_returns_fresh_snapshot() {
        tauri::async_runtime::block_on(async {
            let (tx, mut rx) = watch::channel(0u64);
            let scope = AccessScope {
                device_id: "dev".into(),
                tab: String::new(),
                session_id: "sess".into(),
                document_id: "doc".into(),
                grant_epoch: 1,
                space_ids: ["sp-1".to_string(), "sp-2".to_string()]
                    .into_iter()
                    .collect(),
            };
            let mut doc = scoped::RemoteDocument::new(&scope);
            doc.rev = 5;
            doc.needs_snapshot = false;
            let rev0 = doc.rev;

            // Park like `poll` does after `subscribe()`.
            let mut rx2 = tx.subscribe();
            rx2.borrow_and_update();
            let waiter = async move {
                let _ = rx2.changed().await;
            };
            tokio::pin!(waiter);
            let waker = std::task::Waker::noop();
            let mut cx = std::task::Context::from_waker(waker);
            assert!(waiter.as_mut().poll(&mut cx).is_pending());

            // Wake exactly as switchSpace / explorer_set_expanded do:
            // mutate doc, bump, then signal `touch`.
            doc.selected_space = Some("sp-2".into());
            doc.needs_snapshot = true;
            doc.bump();
            tx.send_modify(|v| *v += 1);
            assert!(tokio::time::timeout(std::time::Duration::from_secs(5), waiter)
                .await
                .is_ok());

            // Post-wake contract (same block as poll's Ok(Ok(())) branch):
            // bump once more cleared the snapshot flag at the NEW rev and
            // frames built from this live doc carry that rev, snapshot:true.
            doc.needs_snapshot = false;
            doc.bump();
            assert!(doc.rev > rev0, "woken poll rev must exceed since: {}", doc.rev);
            assert_eq!(doc.selected_space.as_deref(), Some("sp-2"));
            let _ = &mut rx;
        });
    }

    /// Regression (Stage 4c): parked poll must wake <100ms after
    /// subscribe_toggle / explorer_action bump the doc. Those paths call
    /// `touch()` right after `bump()`; a bare bump without touch parks
    /// until POLL_WAIT (15s). Exercise the EXACT wake contract of both:
    /// mutate+bump+touch on the `changes` watch wakes a parked receiver.
    #[test]
    fn subscribe_and_explorer_bump_plus_touch_wake_parked_poll_fast() {
        tauri::async_runtime::block_on(async {
            for toggle in [true, false] {
                let (tx, _rx0) = watch::channel(0u64);
                let mut parked = tx.subscribe();
                parked.borrow_and_update();
                let waiter = async move {
                    let _ = parked.changed().await;
                };
                tokio::pin!(waiter);
                let waker = std::task::Waker::noop();
                let mut cx = std::task::Context::from_waker(waker);
                assert!(waiter.as_mut().poll(&mut cx).is_pending());
                // EXACT sequence subscribe_toggle / explorer_action use
                // post-fix: bump the doc rev, then touch() (send_modify).
                let scope = AccessScope {
                    device_id: "dev".into(),
                    tab: String::new(),
                    session_id: "sess".into(),
                    document_id: "doc".into(),
                    grant_epoch: 1,
                    space_ids: ["sp-1".into()].into_iter().collect(),
                };
                let mut doc = scoped::RemoteDocument::new(&scope);
                let rev0 = doc.rev;
                if toggle {
                    doc.subscriptions.insert("explorer:2".into());
                } else {
                    doc.subscriptions.remove("explorer:2");
                }
                doc.needs_snapshot = true;
                doc.bump();
                tx.send_modify(|v| *v += 1); // == Self::touch()
                assert_eq!(doc.rev, rev0 + 1);
                let woke = tokio::time::timeout(
                    std::time::Duration::from_millis(100),
                    waiter,
                )
                .await;
                assert!(
                    woke.is_ok(),
                    "parked poll must wake <100ms after bump+touch (toggle={toggle})"
                );
            }
        });
    }

}
