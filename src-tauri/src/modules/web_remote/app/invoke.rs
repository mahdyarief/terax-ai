//! HTTP handlers for `/api/app/session` and `/api/app/invoke`.

use bytes::Bytes;
use http_body_util::{BodyExt, Full, Limited};
use hyper::header::CONTENT_TYPE;
use hyper::{Request, Response, StatusCode};
use serde::Deserialize;

use super::super::server::{caller, json, secure, text, Body, Deps, PeerAddr};
use super::policy::{self, CommandClass, Transport};
use super::sessions::{
    InvokeRequestBody, InvokeResult, SessionError, MAX_APP_TABS_HTTP, MAX_APP_TABS_HTTPS,
    MAX_RELAY_SESSIONS,
};
use crate::modules::web_remote::devices::Caller;

/// Positive allowlist: only the scoped contract table and the commands
/// listed here reach the app; each still passes `policy::allowed` (app
/// grant, Secret only over loopback/HTTPS, never Native). Everything else
/// — `pty_stream_open`, `pty_view_drop`, raw generic relay forwarding — is
/// denied by default.
pub(crate) const RELAY_ALLOWLIST: &[&str] = &[
    "host_detached",
    "host_status",
    "pty_diagnostics",
    "pty_has_foreground_job",
    "pty_has_foreground_process",
    "pty_instance_id",
    "pty_list_shells",
    "pty_session_shell",
    "pty_shell_name",
    "spaces_load",
    "spaces_rev",
    // Full /app/ (parity with the React app, owner decision 2026-12-17):
    // Settings, the palette, explorer writes and the editor. Each still
    // needs the app grant and passes `policy::allowed` first.
    // Settings.
    "settings_update",
    "settings_edit_endpoint",
    "settings_reset",
    "settings_set_lsp_activation",
    "settings_assistant_library",
    "themes_custom_save",
    "themes_custom_delete",
    "lsp_detect",
    "fs_stat",
    "lm_ping",
    "secrets_set",
    "secrets_delete",
    "secrets_has",
    "remote_devices_list",
    "remote_access_status",
    "remote_audit_log",
    "remote_pairing_start",
    // Command palette.
    "palette_query",
    "palette_record_use",
    "palette_record_recent_file",
    // Explorer actions.
    "explorer_create",
    "explorer_delete",
    "explorer_move",
    "explorer_rename",
    "explorer_copy",
    "explorer_paste",
    "explorer_plan_move",
    "explorer_clipboard_set",
    "explorer_relative_path",
    "explorer_extract_zip",
    "fs_search",
    // Editor and Markdown.
    "fs_read_file",
    "fs_download_grant",
    "fs_read_binary",
    "fs_read_bytes",
    "fs_read_head",
    "fs_read_editor_file",
    "fs_publish_html",
    "fs_drop_html",
    "fs_save_editor_file",
    "fs_save_file_as",
    "lsp_probe",
    "asset_grant",
    "asset_revoke",
    "live_server_list",
    "live_server_start",
    "live_server_stop",
    "fs_watch_add",
    "fs_watch_remove",
    "fs_read_dir",
    "fs_canonicalize",
    // Agents launcher: the PATH hint and the agent's notification hooks.
    "agent_command_available",
    "agent_enable_hooks",
    // Git graph: read-only, plus the watch that refreshes it.
    "git_resolve_repo",
    "git_history_page",
    "git_history_remote_web",
    "git_commit_files",
    "git_commit_file_diff",
    "git_diff_content",
    "git_show_commit",
    "git_watch",
    "git_unwatch",
];

const MAX_READ_BYTES: usize = 64 * 1024;
const MAX_WRITE_BYTES: usize = 1024 * 1024;
const MAX_CONTROL_BYTES: usize = 8 * 1024 * 1024;
const MAX_SECRET_BYTES: usize = 16 * 1024;

/// How the request reached us. Loopback is decided by the connection's peer
/// address, never by the `Host` header, which the client chooses: a device on
/// the tailnet or LAN sending `Host: 127.0.0.1` must stay `PlainRemote`.
pub(crate) fn transport_for<B>(deps: &Deps, request: &Request<B>) -> Transport {
    let peer = request
        .extensions()
        .get::<PeerAddr>()
        .map(|peer| peer.0.ip());
    transport_from(deps.https, peer)
}

pub(crate) fn transport_from(https: bool, peer: Option<std::net::IpAddr>) -> Transport {
    if https {
        return Transport::Https;
    }
    match peer {
        Some(ip) if ip.to_canonical().is_loopback() => Transport::Loopback,
        _ => Transport::PlainRemote,
    }
}

/// The part of the `/api/app` gate every route shares: a paired device, its
/// `app` grant, and a running relay. The caller's device is returned so the
/// route can bind its session or transfer id to it.
pub(crate) fn app_caller(
    deps: &Deps,
    headers: &hyper::header::HeaderMap,
) -> Result<Caller, Box<Response<Body>>> {
    let Some(caller) = caller(deps, headers) else {
        return Err(Box::new(secure(text(
            StatusCode::UNAUTHORIZED,
            "Pair this device first.",
        ))));
    };
    if !caller.grant.app {
        return Err(Box::new(secure(text(
            StatusCode::FORBIDDEN,
            "This device may not use the app.",
        ))));
    }
    if deps.relay.is_none() {
        return Err(Box::new(secure(text(
            StatusCode::SERVICE_UNAVAILABLE,
            "Relay sessions are unavailable.",
        ))));
    }
    Ok(caller)
}

/// The whole gate a full-app route must pass, exactly as `/api/app/invoke`
/// does: paired device, `app` grant, relay, Host/Origin (checked earlier), and
/// the command class for the transport. Upload routes ask for `Write`,
/// download routes for `Read`.
pub(crate) fn authorize_app_request(
    deps: &Deps,
    request: &Request<ReqBody>,
    class: CommandClass,
) -> Result<Caller, Box<Response<Body>>> {
    let caller = app_caller(deps, request.headers())?;
    let transport = transport_for(deps, request);
    if !policy::allowed_class(class, "", caller.grant.app, transport) {
        return Err(Box::new(secure(text(
            StatusCode::FORBIDDEN,
            "This command is not allowed here.",
        ))));
    }
    Ok(caller)
}

fn max_body_for(class: CommandClass) -> usize {
    match class {
        CommandClass::Read => MAX_READ_BYTES,
        CommandClass::Write => MAX_WRITE_BYTES,
        CommandClass::Control => MAX_CONTROL_BYTES,
        CommandClass::Secret => MAX_SECRET_BYTES,
        CommandClass::Native => 0,
    }
}

#[derive(Deserialize)]
struct SessionRequest {
    #[serde(default)]
    session: Option<String>,
    /// The `/app` tab id this page kept from an earlier load.
    #[serde(default)]
    tab: Option<String>,
}

fn refused_session(err: SessionError) -> Response<Body> {
    match err {
        SessionError::TooManyTabs(cap) => secure(text(
            StatusCode::CONFLICT,
            &format!("This browser already has {cap} Terax tabs open. Close one, then reload."),
        )),
        SessionError::TooManySessions => secure(text(
            StatusCode::SERVICE_UNAVAILABLE,
            &format!(
                "Terax already serves {MAX_RELAY_SESSIONS} browser tabs. Close one, then reload."
            ),
        )),
        SessionError::NotFound => secure(text(StatusCode::NOT_FOUND, "Session not found.")),
        SessionError::HostFailed(err) => secure(text(StatusCode::INTERNAL_SERVER_ERROR, &err)),
    }
}

pub(crate) async fn handle_session(deps: &Deps, request: Request<ReqBody>) -> Response<Body> {
    let Some(caller) = caller(deps, request.headers()) else {
        return secure(text(StatusCode::UNAUTHORIZED, "Pair this device first."));
    };
    if !caller.grant.app {
        return secure(text(
            StatusCode::FORBIDDEN,
            "This device may not open the full app.",
        ));
    }
    let Some(relay) = &deps.relay else {
        return secure(text(
            StatusCode::SERVICE_UNAVAILABLE,
            "Relay sessions are unavailable.",
        ));
    };
    if let Some(limiter) = &deps.rate_limit {
        if !limiter.check(&caller.id) {
            return secure(text(
                StatusCode::TOO_MANY_REQUESTS,
                "Too many commands; slow down.",
            ));
        }
    }
    // Over HTTP/1.1 a browser opens six connections to a host and each tab
    // keeps two; HTTPS multiplexes them.
    let tab_cap = if transport_for(deps, &request) == Transport::Https {
        MAX_APP_TABS_HTTPS
    } else {
        MAX_APP_TABS_HTTP
    };
    // Assigned check: access provider injected via Deps must have >=1 live space.
    {
        let probe = crate::modules::web_remote::access::AccessScope {
            device_id: caller.id.clone(), tab: String::new(), session_id: String::new(),
            document_id: String::new(), grant_epoch: caller.grant_epoch,
            space_ids: caller.space_ids.clone(),
        };
        if !deps.access.assigned(&probe) {
            return super::super::server::access_error_response(
                crate::modules::web_remote::access::AccessError::unassigned(), 0);
        }
    }
    let doc_hdr = request
        .headers()
        .get(crate::modules::web_remote::http_rules::DOCUMENT_HEADER)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    if !crate::modules::web_remote::access::valid_document_nonce(&doc_hdr) {
        return super::super::server::access_error_response(
            crate::modules::web_remote::access::AccessError::invalid_request("missing or invalid document"), 0);
    }
    let body = match read_limited(request.into_body(), 4096).await {
        Ok(b) => b,
        Err(resp) => return *resp,
    };
    let (requested, tab) = if body.is_empty() {
        (None, None)
    } else {
        serde_json::from_slice::<SessionRequest>(&body)
            .map(|r| (r.session, r.tab))
            .unwrap_or_default()
    };
    match relay
        .create_or_reuse_scoped(
            &caller.id,
            tab.as_deref(),
            requested.as_deref(),
            tab_cap,
            &doc_hdr,
            caller.grant_epoch,
        )
        .await
    {
        Ok(info) => secure(json(
            StatusCode::OK,
            &serde_json::json!({
                "id": info.id,
                "label": info.label,
                "tab": info.tab,
                // Nobody is at the host: the browser takes over its spaces.
                "headless": super::super::is_headless(),
                "deviceName": caller.name,
                "grant": {"app": caller.grant.app, "input": caller.grant.input, "tabs": caller.grant.tabs},
            }),
        )),
        Err(err) => refused_session(err),
    }
}

#[derive(Deserialize)]
struct InvokeJsonPayload {
    session: String,
    cmd: String,
    #[serde(default = "default_args")]
    args: serde_json::Value,
}

fn default_args() -> serde_json::Value {
    serde_json::json!({})
}

use crate::modules::web_remote::server::ReqBody;

pub(crate) async fn handle_invoke(deps: &Deps, mut request: Request<ReqBody>) -> Response<Body> {
    let doc_hdr_early = request
        .headers()
        .get(crate::modules::web_remote::http_rules::DOCUMENT_HEADER)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let _ = &mut request;
    let caller = match app_caller(deps, request.headers()) {
        Ok(caller) => caller,
        Err(response) => return *response,
    };
    let Some(relay) = &deps.relay else {
        return secure(text(
            StatusCode::SERVICE_UNAVAILABLE,
            "Relay sessions are unavailable.",
        ));
    };
    let transport = transport_for(deps, &request);
    let invoke_headers: Vec<(String, String)> = request
        .headers()
        .get("x-terax-invoke-headers")
        .and_then(|v| v.to_str().ok())
        .and_then(|raw| serde_json::from_str::<std::collections::HashMap<String, String>>(raw).ok())
        .map(|map| {
            map.into_iter()
                .filter(|(k, _)| k.to_ascii_lowercase().starts_with("x-"))
                .collect()
        })
        .unwrap_or_default();
    let header_cmd = request
        .headers()
        .get("x-terax-cmd")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let header_session = request
        .headers()
        .get("x-terax-session")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    // Reject ALL raw relay invocations (header-form / InvokeBody::Raw)
    // for remote browser sessions: the positive allowlist must never
    // admit a raw body. WS reaches this same handler via ws::carry/respond,
    // so both transports get 403 ("No raw command ... fallback").
    if header_cmd.is_some() && header_session.is_some() {
        return secure(text(StatusCode::FORBIDDEN, "403 forbidden"));
    }
    let (session_id, cmd, class, body) =
        if let (Some(cmd), Some(session_id)) = (header_cmd, header_session) {
            let Some(class) = policy::class(&cmd) else {
                return secure(text(StatusCode::FORBIDDEN, "Command is not allowed."));
            };
            if !policy::allowed_class(class, &cmd, caller.grant.app, transport) {
                return secure(text(StatusCode::FORBIDDEN, "Command is not allowed."));
            }
            let bytes = match read_limited(request.into_body(), max_body_for(class)).await {
                Ok(b) => b,
                Err(resp) => return *resp,
            };
            (session_id, cmd, class, InvokeRequestBody::Raw(bytes))
        } else {
            let bytes = match read_limited(request.into_body(), MAX_CONTROL_BYTES).await {
                Ok(b) => b,
                Err(resp) => return *resp,
            };
            let Ok(payload) = serde_json::from_slice::<InvokeJsonPayload>(&bytes) else {
                return secure(text(StatusCode::BAD_REQUEST, "Invalid invoke payload."));
            };
            let Some(class) = policy::class(&payload.cmd) else {
                return secure(text(StatusCode::FORBIDDEN, "Command is not allowed."));
            };
            if !policy::allowed_class(class, &payload.cmd, caller.grant.app, transport) {
                return secure(text(StatusCode::FORBIDDEN, "Command is not allowed."));
            }
            if bytes.len() > max_body_for(class) {
                return secure(text(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "That request body is too large.",
                ));
            }
            (
                payload.session,
                payload.cmd,
                class,
                InvokeRequestBody::Json(payload.args),
            )
        };

    if matches!(body, InvokeRequestBody::Raw(_)) {
        return secure(text(StatusCode::FORBIDDEN, "403 forbidden"));
    }
    // Views bypass the per-device budget; see `handoff_exempt`.
    if !super::audit::admits(deps.rate_limit.as_deref(), &caller.id, &cmd) {
        return secure(text(
            StatusCode::TOO_MANY_REQUESTS,
            "Too many commands; slow down.",
        ));
    }

    if let Some(audit) = &deps.audit {
        audit.record(&caller.id, &caller.name, &cmd, class);
    }

    // Mandatory scoped binding before ANY dispatch, raw or JSON, scoped
    // or relayed: the session must be live for (device, document, epoch).
    if let Err(e) = relay.lookup_scoped(&session_id, &caller.id, &doc_hdr_early, caller.grant_epoch) {
        return super::super::server::access_error_response(e, 0);
    }

    if !super::scoped::SCOPED_COMMANDS.contains(&cmd.as_str())
        && !RELAY_ALLOWLIST.contains(&cmd.as_str())
    {
        return super::super::server::access_error_response(
            crate::modules::web_remote::access::AccessError::denied(
                "command not permitted for browser sessions",
            ),
            0,
        );
    }

    // Scoped Solid table: routed directly to the access provider, never to
    // the generic relay. Exact HTTP codes via `access_error_response`.
    if super::scoped::SCOPED_COMMANDS.contains(&cmd.as_str()) {
        // Mandatory scoped binding already verified above for every
        // invoke; this branch only routes to the access provider.
        let args = match &body {
            InvokeRequestBody::Json(v) => v.clone(),
            InvokeRequestBody::Raw(b) => match serde_json::from_slice::<serde_json::Value>(b) {
                Ok(v) => v,
                Err(_) => {
                    return super::super::server::access_error_response(
                        crate::modules::web_remote::access::AccessError::invalid_request(
                            "args must be JSON",
                        ),
                        0,
                    )
                }
            },
        };
        let doc_hdr = doc_hdr_early.clone();
        let scope = crate::modules::web_remote::access::AccessScope {
            device_id: caller.id.clone(),
            tab: String::new(),
            session_id: session_id.clone(),
            document_id: doc_hdr,
            grant_epoch: caller.grant_epoch,
            space_ids: caller.space_ids.clone(),
        };
        return match deps.access.app_invoke(scope, cmd.clone(), args).await {
            Ok(value) => secure(json(StatusCode::OK, &value)),
            Err(error) => super::super::server::access_error_response(error, 0),
        };
    }

    match relay
        .invoke(&session_id, &caller.id, &cmd, body, invoke_headers)
        .await
    {
        Ok(InvokeResult::OkJson(s)) => secure(
            Response::builder()
                .status(StatusCode::OK)
                .header(CONTENT_TYPE, "application/json")
                .body(Full::new(Bytes::from(s)).boxed())
                .unwrap(),
        ),
        Ok(InvokeResult::OkRaw(b)) => secure(
            Response::builder()
                .status(StatusCode::OK)
                .header(CONTENT_TYPE, "application/octet-stream")
                .body(Full::new(Bytes::from(b)).boxed())
                .unwrap(),
        ),
        Ok(InvokeResult::Err(err)) => secure(json(StatusCode::BAD_REQUEST, &err)),
        Err(SessionError::NotFound) => secure(text(StatusCode::NOT_FOUND, "Session not found.")),
        Err(SessionError::HostFailed(err)) => secure(text(StatusCode::BAD_GATEWAY, &err)),
        Err(err) => refused_session(err),
    }
}

async fn read_limited(body: ReqBody, limit: usize) -> Result<Vec<u8>, Box<Response<Body>>> {
    let collected = Limited::new(body, limit).collect().await.map_err(|_| {
        Box::new(secure(text(
            StatusCode::PAYLOAD_TOO_LARGE,
            "That request body is too large.",
        )))
    })?;
    Ok(collected.to_bytes().to_vec())
}

#[cfg_attr(not(test), allow(dead_code))]
struct AllowAllAccess;
impl crate::modules::web_remote::access::AccessProvider for AllowAllAccess {
    fn current(&self, _s: &crate::modules::web_remote::access::AccessScope) -> bool { true }
    fn assigned(&self, _s: &crate::modules::web_remote::access::AccessScope) -> bool { true }
    fn snapshot(&self, _s: &crate::modules::web_remote::access::AccessScope) -> Result<crate::modules::web_remote::tabs::TabSnapshot, crate::modules::web_remote::access::AccessError> { Ok(crate::modules::web_remote::tabs::TabSnapshot{version:1,tabs:vec![]}) }
    fn authorize_pty(&self, _s: &crate::modules::web_remote::access::AccessScope, _p: u32) -> Result<(), crate::modules::web_remote::access::AccessError> { Ok(()) }
}
#[cfg(test)]
mod tests {
    use std::future::Future;
    use std::pin::Pin;
    use std::sync::{Arc, Mutex};

    use hyper::header::HOST;

    use super::super::sessions::{RelayHost, SessionManager};
    use super::*;

    struct MockHost {
        calls: Mutex<Vec<(String, String)>>,
    }

    impl MockHost {
        fn new() -> Self {
            Self {
                calls: Mutex::new(Vec::new()),
            }
        }
    }

    impl RelayHost for MockHost {
        fn open_relay<'a>(
            &'a self,
            _label: &'a str,
        ) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send + 'a>> {
            Box::pin(async { Ok(()) })
        }

        fn close_relay(&self, _label: &str) {}

        fn invoke<'a>(
            &'a self,
            label: &'a str,
            cmd: &'a str,
            body: InvokeRequestBody,
            _headers: Vec<(String, String)>,
            _callback_id: u32,
            _error_id: u32,
        ) -> Pin<Box<dyn Future<Output = Result<InvokeResult, String>> + Send + 'a>> {
            let label = label.to_string();
            let cmd = cmd.to_string();
            Box::pin(async move {
                self.calls.lock().unwrap().push((label, cmd.clone()));
                match body {
                    InvokeRequestBody::Raw(b) => Ok(InvokeResult::OkRaw(b)),
                    InvokeRequestBody::Json(_) => {
                        if cmd == "pty_list_shells" {
                            Ok(InvokeResult::OkJson("[\"bash\"]".into()))
                        } else {
                            Ok(InvokeResult::Err(serde_json::json!("boom")))
                        }
                    }
                }
            })
        }
    }

    #[test]
    fn every_relayed_command_is_classified_and_never_native() {
        for cmd in RELAY_ALLOWLIST {
            let class = super::super::policy::class(cmd);
            assert!(class.is_some(), "{cmd} has no policy class");
            assert_ne!(
                class,
                Some(super::super::policy::CommandClass::Native),
                "{cmd} is native-only"
            );
        }
        for cmd in ["secrets_get", "secrets_get_all", "remote_access_start", "remote_device_revoke"] {
            assert!(!RELAY_ALLOWLIST.contains(&cmd), "{cmd} must not be relayed");
        }
        for cmd in ["settings_update", "palette_query", "explorer_create", "fs_save_editor_file"] {
            assert!(RELAY_ALLOWLIST.contains(&cmd), "{cmd} is part of /app/ parity");
        }
    }

    #[test]
    fn loopback_comes_from_the_peer_address_never_the_host_header() {
        use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

        let tailnet = IpAddr::V4(Ipv4Addr::new(100, 84, 56, 62));
        assert_eq!(transport_from(false, Some(tailnet)), Transport::PlainRemote);
        assert_eq!(transport_from(false, None), Transport::PlainRemote);
        assert_eq!(
            transport_from(false, Some(IpAddr::V4(Ipv4Addr::LOCALHOST))),
            Transport::Loopback
        );
        assert_eq!(
            transport_from(false, Some(IpAddr::V6(Ipv6Addr::LOCALHOST))),
            Transport::Loopback
        );
        // ::ffff:127.0.0.1, as a dual-stack listener reports it.
        assert_eq!(
            transport_from(
                false,
                Some(IpAddr::V6(Ipv4Addr::LOCALHOST.to_ipv6_mapped()))
            ),
            Transport::Loopback
        );
        assert_eq!(transport_from(true, Some(tailnet)), Transport::Https);

        // A tailnet peer naming 127.0.0.1 in Host stays remote.
        let request = Request::builder()
            .header(HOST, "127.0.0.1:18761")
            .extension(PeerAddr(std::net::SocketAddr::new(tailnet, 50000)))
            .body(())
            .unwrap();
        let peer = request.extensions().get::<PeerAddr>().map(|p| p.0.ip());
        assert_eq!(transport_from(false, peer), Transport::PlainRemote);
    }

    #[tokio::test]
    async fn invoke_enforces_grant_policy_and_forwards_json_and_raw() {
        use std::sync::atomic::AtomicUsize;
        use tokio::sync::watch;

        use crate::modules::web_remote::devices::{DeviceStore, Grant, Pairing};
        use crate::modules::web_remote::http_rules::HostPolicy;
        use crate::modules::web_remote::server::{accept_loop, Assets, TabEvents};
        use crate::modules::web_remote::stream::{PtySessions, StreamLimits};
        use crate::modules::web_remote::tabs::TabRegistry;

        struct NoAssets;
        impl Assets for NoAssets {
            fn read(&self, _: &str) -> Option<Vec<u8>> {
                None
            }
        }
        struct NoPtys;
        impl PtySessions for NoPtys {
            fn terminal(
                &self,
                _: u32,
            ) -> Option<Arc<dyn crate::modules::web_remote::stream::Terminal>> {
                None
            }
        }
        struct NoEvents;
        impl TabEvents for NoEvents {
            fn open(&self, _: &str, _: &str) -> Option<u32> {
                None
            }
            fn close(&self, _: u32) -> bool {
                false
            }
        }

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let devices = Arc::new(DeviceStore::memory());
        let (info, token) = devices.add("browser");
        let host = Arc::new(MockHost::new());
        let relay = Arc::new(SessionManager::new(host.clone()));
        let sessions = relay.clone();
        let (_stop_tx, stop_rx) = watch::channel(false);
        let documents = Arc::new(crate::modules::web_remote::access::DocumentRegistry::default());

        let deps = Deps {
            assets: Arc::new(NoAssets),
            tabs: Arc::new(TabRegistry::new()),
            hosts: HostPolicy::loopback(port),
            viewers: Arc::new(AtomicUsize::new(0)),
            devices: devices.clone(),
            pairing: Arc::new(Pairing::default()),
            sessions: Arc::new(NoPtys),
            limits: Arc::new(StreamLimits::default()),
            events: Arc::new(NoEvents),
            https: false,
            relay: Some(relay),
            schemes: None,
            ports: None,
            audit: None,
            rate_limit: None,
            transfers: None,
            access: Arc::new(AllowAllAccess),
            documents: documents.clone(),
            qa_pairing_code: None,
            qa_space_ids: Default::default(),
        };
        tokio::spawn(accept_loop(listener, deps, stop_rx));

        let client = reqwest_free_post(port, &token); let _ = &client;

        // No app grant -> 403
        let (status, _) = client("/api/app/session", &[], b"{}").await;
        assert_eq!(status, 403);

        // Grant app -> 200
        assert!(devices.update(
            &info.id,
            Grant {
                input: false,
                tabs: false,
                app: true,
            }
        ));
        let doc = crate::modules::web_remote::access::mint_document_nonce();
        let epoch = devices.authenticate(&token).map(|c| c.grant_epoch).unwrap_or(0);
        assert!(documents.bind(&doc, &info.id, epoch));
        let (status, body) = client("/api/app/session", &[("x-terax-document", doc.as_str())], b"{}").await;
        assert_eq!(status, 200, "{}", String::from_utf8_lossy(&body));
        let sess: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let session_id = sess["id"].as_str().unwrap().to_string();
        let tab = sess["tab"].as_str().unwrap().to_string();
        assert_eq!(sess["label"], format!("remote-{}-{tab}", info.id), "{sess}");
        assert_eq!(sess["headless"], serde_json::json!(false), "{sess}");
        assert!(sess["deviceName"].is_string(), "{sess}");

        // Native command -> 403
        let native_body = serde_json::json!({
            "session": session_id,
            "cmd": "open_settings_window",
            "args": {}
        });
        let (status, _) = client(
            "/api/app/invoke",
            &[("x-terax-document", doc.as_str())],
            serde_json::to_vec(&native_body).unwrap().as_slice(),
        )
        .await;
        assert_eq!(status, 403);

        // Allowed JSON command -> 200
        let ok_body = serde_json::json!({
            "session": session_id,
            "cmd": "pty_list_shells",
            "args": {}
        });
        let (status, body) = client(
            "/api/app/invoke",
            &[("x-terax-document", doc.as_str())],
            serde_json::to_vec(&ok_body).unwrap().as_slice(),
        )
        .await;
        assert_eq!(status, 200);
        assert_eq!(body, b"[\"bash\"]");

        // Error response -> 400
        let err_body = serde_json::json!({
            "session": session_id,
            "cmd": "pty_diagnostics",
            "args": {}
        });
        let (status, body) = client(
            "/api/app/invoke",
            &[("x-terax-document", doc.as_str())],
            serde_json::to_vec(&err_body).unwrap().as_slice(),
        )
        .await;
        assert_eq!(status, 400);
        assert_eq!(body, b"\"boom\"");

        // Raw invoke -> 403 (ALL raw rejected, HTTP; WS shares handler)
        for raw_cmd in ["pty_list_shells", "sys_resource_usage", "fs_read_dir"] {
            let (status, _) = client(
                "/api/app/invoke",
                &[
                    ("x-terax-document", doc.as_str()),
                    ("X-Terax-Session", &session_id),
                    ("X-Terax-Cmd", raw_cmd),
                ],
                b"\x01\x02\x03",
            )
            .await;
            assert_eq!(status, 403, "raw {raw_cmd} must be 403");
        }

        // Raw filesystem command -> positive allowlist deny (403)
        let (status, _) = client(
            "/api/app/invoke",
            &[
                ("x-terax-document", doc.as_str()),
                ("X-Terax-Session", &session_id),
                ("X-Terax-Cmd", "fs_write_file"),
            ],
            b"\x01\x02\x03",
        )
        .await;
        assert_eq!(status, 403);

        // The tab id comes back on a reload; a second tab gets its own.
        let reload = serde_json::json!({ "tab": tab });
        let (status, body) = client(
            "/api/app/session",
            &[("x-terax-document", doc.as_str())],
            serde_json::to_vec(&reload).unwrap().as_slice(),
        )
        .await;
        assert_eq!(status, 200);
        let reloaded: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(reloaded["tab"], serde_json::json!(tab));
        let doc = crate::modules::web_remote::access::mint_document_nonce();
        let epoch = devices.authenticate(&token).map(|c| c.grant_epoch).unwrap_or(0);
        assert!(documents.bind(&doc, &info.id, epoch));
        let (status, body) = client("/api/app/session", &[("x-terax-document", doc.as_str())], b"{}").await;
        assert_eq!(status, 200, "{}", String::from_utf8_lossy(&body));
        let second: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_ne!(second["tab"], serde_json::json!(tab));

        // Both tabs stream: over plain HTTP a third is refused with 409.
        let _a = sessions
            .subscribe(reloaded["id"].as_str().unwrap(), &info.id, None)
            .unwrap();
        let _b = sessions
            .subscribe(second["id"].as_str().unwrap(), &info.id, None)
            .unwrap();
        let (status, body) = client("/api/app/session", &[("x-terax-document", doc.as_str())], b"{}").await;
        assert_eq!(status, 409, "{}", String::from_utf8_lossy(&body));
    }

    type PostFuture = Pin<Box<dyn Future<Output = (u16, Vec<u8>)> + Send>>;

    fn reqwest_free_post(
        port: u16,
        token: &str,
    ) -> impl Fn(&str, &[(&str, &str)], &[u8]) -> PostFuture {
        let token = token.to_string();
        move |path: &str, extra: &[(&str, &str)], body: &[u8]| {
            let path = path.to_string();
            let extra: Vec<(String, String)> = extra
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect();
            let body = body.to_vec();
            let token = token.clone();
            Box::pin(async move {
                use tokio::io::{AsyncReadExt, AsyncWriteExt};
                let mut stream = tokio::net::TcpStream::connect(("127.0.0.1", port))
                    .await
                    .unwrap();
                let mut req = format!(
                    "POST {path} HTTP/1.1\r\nHost: localhost:{port}\r\nOrigin: http://localhost:{port}\r\nX-Terax-Remote: 1\r\nCookie: terax_remote={token}\r\nContent-Length: {}\r\nConnection: close\r\n",
                    body.len()
                );
                for (k, v) in extra {
                    req.push_str(&format!("{k}: {v}\r\n"));
                }
                req.push_str("\r\n");
                stream.write_all(req.as_bytes()).await.unwrap();
                stream.write_all(&body).await.unwrap();
                let mut raw = Vec::new();
                stream.read_to_end(&mut raw).await.unwrap();
                let split = raw.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
                let head = String::from_utf8_lossy(&raw[..split]);
                let status: u16 = head
                    .lines()
                    .next()
                    .unwrap()
                    .split_whitespace()
                    .nth(1)
                    .unwrap()
                    .parse()
                    .unwrap();
                (status, raw[split + 4..].to_vec())
            })
        }
    }
}
