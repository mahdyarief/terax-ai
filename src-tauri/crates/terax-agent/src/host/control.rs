//! The control endpoint, in the host (Task 4.4).
//!
//! Today the app binds a loopback TCP port and bakes its address and a
//! per-pane token into every shell's environment. A shell that outlives the
//! app would then call a port nobody listens on. The host owns the shells,
//! so it owns the address: a Unix socket next to its own (`control.sock`,
//! 0600, peer uid checked like the host socket), named for `terax-cli` in
//! `control.json` (0600).
//!
//! What arrives on it:
//!
//! - `grant` (host token): the app maps a pane's token to the host's pty id
//!   after opening the shell. Only a token the host knows is accepted by
//!   `hook`.
//! - `hook` (pane token): an agent's event. The host maps the token to its
//!   pty, queues the event in a bounded ring (256, oldest dropped) and
//!   forwards it to every follower. A decision is answered `ask`: the
//!   approval UI stays in the app, which reads the event as a follower.
//! - `follow` (host token): an app or `terax-cli` says "send me events".
//!   The queue is flushed before any new event, so nothing is lost while
//!   no app is attached and nothing arrives twice.
//! - `ping`, `identify`, `capabilities`.
//!
//! No TCP here, and no new way in: the socket is in a 0700 directory, mode
//! 0600, and the peer's uid must be the host's own. The web remote's own
//! checks stay in the app, in front of this.

use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::{self, BufRead, BufReader, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::Path;
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use crate::host::peer;

/// Events kept while no follower is attached.
pub const QUEUE: usize = 256;
/// The longest request line accepted.
const MAX_LINE: usize = 64 * 1024;
/// The protocol number the app and `terax-cli` already speak.
const PROTOCOL: u16 = 1;
/// What a hook request is answered when the host cannot ask a window.
const ASK: &str = "ask";

/// The shared control state: who may hook, what is queued, who listens.
pub struct Control {
    token: String,
    panes: Mutex<HashMap<u32, String>>,
    queue: Mutex<VecDeque<String>>,
    followers: Mutex<Vec<Sender<String>>>,
    decisions: Mutex<HashMap<String, Sender<Value>>>,
}

impl Control {
    /// A host with a fresh token. Every `grant`, `follow` and the descriptor
    /// carry it; a pane token is minted by the app and granted here.
    pub fn new() -> Arc<Control> {
        Arc::new(Control {
            token: random_token(),
            panes: Mutex::new(HashMap::new()),
            queue: Mutex::new(VecDeque::new()),
            followers: Mutex::new(Vec::new()),
            decisions: Mutex::new(HashMap::new()),
        })
    }

    /// The token in `control.json`; the app and `terax-cli` read it there.
    pub fn token(&self) -> &str {
        &self.token
    }

    /// Maps an app-minted pane token to the pty it belongs to.
    pub fn grant(&self, pty: u32, token: String) {
        self.panes.lock().unwrap().insert(pty, token);
    }

    /// Forgets a pty's token (its shell ended).
    pub fn revoke(&self, pty: u32) {
        self.panes.lock().unwrap().remove(&pty);
    }

    /// The pty a pane token belongs to.
    pub fn pane(&self, token: &str) -> Option<u32> {
        self.panes
            .lock()
            .unwrap()
            .iter()
            .find(|(_, known)| known.as_str() == token)
            .map(|(pty, _)| *pty)
    }

    /// One event, from an authenticated pane token. The line is what every
    /// follower receives: `{"pty":7,"event":{...}}`.
    pub fn hook(&self, token: &str, event: &Value) -> Result<u32, &'static str> {
        let pty = self.pane(token).ok_or("unauthorized")?;
        self.deliver(json!({ "pty": pty, "event": event }).to_string());
        Ok(pty)
    }

    /// Queues and forwards one event line.
    fn deliver(&self, line: String) {
        {
            let mut queue = self.queue.lock().unwrap();
            if queue.len() == QUEUE {
                queue.pop_front();
            }
            queue.push_back(line.clone());
        }
        let mut followers = self.followers.lock().unwrap();
        followers.retain(|follower| follower.send(line.clone()).is_ok());
    }

    /// Registers a follower; the queue arrives first, in order.
    fn follow(&self) -> Receiver<String> {
        let (tx, rx) = mpsc::channel();
        let queued: Vec<String> = self.queue.lock().unwrap().drain(..).collect();
        for line in queued {
            let _ = tx.send(line);
        }
        self.queue.lock().unwrap().clear();
        self.followers.lock().unwrap().push(tx);
        rx
    }

    /// Whether anyone is listening right now (for an honest reply).
    pub fn has_follower(&self) -> bool {
        !self.followers.lock().unwrap().is_empty()
    }

    /// Queues and forwards one already-formatted event line.
    pub fn deliver_line(&self, line: String) {
        self.deliver(line);
    }

    /// Registers a pending decision channel under `id`.
    pub fn register_decision(&self, id: String, sender: Sender<Value>) {
        self.decisions.lock().unwrap().insert(id, sender);
    }

    /// Resolves a pending decision. Returns false when `id` is unknown.
    pub fn resolve_decision(&self, id: &str, decision: Value) -> bool {
        if let Some(sender) = self.decisions.lock().unwrap().remove(id) {
            sender.send(decision).is_ok()
        } else {
            false
        }
    }

    /// Forgets a pending decision (timeout / disconnect).
    pub fn discard_decision(&self, id: &str) {
        self.decisions.lock().unwrap().remove(id);
    }
}

/// 16 random bytes as hex, from `/dev/urandom` (no dependency for this).
fn random_token() -> String {
    let mut bytes = [0u8; 16];
    if let Ok(mut file) = fs::File::open("/dev/urandom") {
        use std::io::Read;
        let _ = file.read_exact(&mut bytes);
    } else {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        bytes[..8].copy_from_slice(&(now as u64).to_le_bytes());
        bytes[8..].copy_from_slice(&(std::process::id() as u64).to_le_bytes());
    }
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Writes `control.json` (0600) where the app and `terax-cli` look.
pub fn write_descriptor(path: &Path, address: &Path, token: &str) -> io::Result<()> {
    write_descriptor_with(path, address, token, "")
}

/// The same, with the pty instance id a saved layout matches on.
pub fn write_descriptor_with(
    path: &Path,
    address: &Path,
    token: &str,
    instance: &str,
) -> io::Result<()> {
    let body = json!({
        "protocol": PROTOCOL,
        "address": address.to_string_lossy(),
        "token": token,
        "pid": std::process::id(),
        "app_version": env!("CARGO_PKG_VERSION"),
        "host": true,
        "instance": instance,
    });
    let temp = path.with_extension("json.tmp");
    fs::write(&temp, serde_json::to_vec(&body).map_err(io::Error::other)?)?;
    fs::set_permissions(&temp, fs::Permissions::from_mode(0o600))?;
    fs::rename(&temp, path)
}

/// Listens on `path` until the process ends. Each accepted connection is
/// served on its own thread; a `follow` connection lives until it breaks.
pub fn listen(path: &Path, control: Arc<Control>) -> io::Result<UnixListener> {
    let listener = UnixListener::bind(path)?;
    fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    let accept = listener.try_clone()?;
    std::thread::Builder::new()
        .name("terax-host-control".into())
        .spawn(move || {
            for stream in accept.incoming().flatten() {
                if !owns_peer(&stream) {
                    eprintln!("terax-agent host: refused control peer");
                    continue;
                }
                let control = control.clone();
                let _ = std::thread::Builder::new()
                    .name("terax-host-control-client".into())
                    .spawn(move || {
                        let _ = serve(stream, control);
                    });
            }
        })?;
    Ok(listener)
}

fn owns_peer(stream: &UnixStream) -> bool {
    match peer::peer_uid(stream) {
        Ok(uid) => peer::is_own_peer(uid, super::current_uid()),
        Err(_) => false,
    }
}

/// One connection: requests until it ends, or events after `follow`.
fn serve(stream: UnixStream, control: Arc<Control>) -> io::Result<()> {
    let mut writer = stream.try_clone()?;
    let reader = BufReader::new(stream);
    for line in reader.lines() {
        let line = line?;
        if line.len() > MAX_LINE {
            reply(&mut writer, json!({
                "protocol": PROTOCOL, "id": "server", "ok": false,
                "error": { "code": "message_too_large", "message": "request too large" }
            }))?;
            continue;
        }
        let request: Value = match serde_json::from_str(&line) {
            Ok(value) => value,
            Err(error) => {
                reply(&mut writer, json!({
                    "protocol": PROTOCOL, "id": "server", "ok": false,
                    "error": { "code": "invalid_json", "message": error.to_string() }
                }))?;
                continue;
            }
        };
        if request.get("method").and_then(Value::as_str) == Some("follow") {
            if !host_token_ok(&request, &control) {
                reply(&mut writer, failure(&request, "unauthorized", "wrong host token"))?;
                continue;
            }
            reply(&mut writer, success(&request, json!({ "following": true })))?;
            stream_events(&mut writer, control.follow());
            return Ok(());
        }
        if request.get("method").and_then(Value::as_str) == Some("hook") {
            handle_hook(&mut writer, &request, &control)?;
            continue;
        }
        if request.get("method").and_then(Value::as_str) == Some("decision") {
            if !host_token_ok(&request, &control) {
                reply(&mut writer, failure(&request, "unauthorized", "wrong host token"))?;
                continue;
            }
            let id = request.pointer("/params/id").and_then(Value::as_str).unwrap_or("");
            let decision = request.get("params").and_then(|p| p.get("decision")).cloned().unwrap_or(Value::Null);
            let ok = control.resolve_decision(id, decision);
            reply(&mut writer, success(&request, json!({ "resolved": ok })))?;
            continue;
        }
        reply(&mut writer, dispatch(&request, &control))?;
    }
    Ok(())
}

fn dispatch(request: &Value, control: &Control) -> Value {
    let method = request.get("method").and_then(Value::as_str).unwrap_or("");
    if request.get("protocol").and_then(Value::as_u64) != Some(u64::from(PROTOCOL)) {
        return failure(request, "unsupported_protocol", "this host speaks control protocol 1");
    }
    match method {
        "ping" => success(request, json!({
            "pong": true, "protocol": PROTOCOL, "host": true,
            "app_version": env!("CARGO_PKG_VERSION"),
        })),
        "capabilities" => success(request, json!({
            "protocol": PROTOCOL,
            "methods": ["ping", "identify", "capabilities", "hook", "grant", "follow"],
            "host": true,
        })),
        "identify" => success(request, json!({
            "program": "terax-agent", "version": env!("CARGO_PKG_VERSION"),
            "instance": "host",
        })),
        "grant" => {
            if !host_token_ok(request, control) {
                return failure(request, "unauthorized", "wrong host token");
            }
            let pty = request.pointer("/params/pty").and_then(Value::as_u64);
            let token = request.pointer("/params/token").and_then(Value::as_str);
            match (pty, token) {
                (Some(pty), Some(token)) if !token.is_empty() => {
                    control.grant(pty as u32, token.to_string());
                    success(request, json!({ "granted": pty }))
                }
                _ => failure(request, "invalid_params", "grant needs pty and token"),
            }
        }
        "hook" => {
            let token = request.get("token").and_then(Value::as_str).unwrap_or("");
            let event = request.get("params").cloned().unwrap_or(Value::Null);
            match control.hook(token, &event) {
                Ok(pty) => success(request, json!({ "accepted": true, "decision": ASK, "pty": pty })),
                Err(code) => failure(request, code, "this token is not a pane of this host"),
            }
        }
        other => failure(request, "unknown_method", &format!("the host does not serve {other:?}")),
    }
}

fn host_token_ok(request: &Value, control: &Control) -> bool {
    request.get("token").and_then(Value::as_str) == Some(control.token())
}

fn handle_hook(writer: &mut UnixStream, request: &Value, control: &Control) -> io::Result<()> {
    use std::time::Duration;

    let token = request.get("token").and_then(Value::as_str).unwrap_or("");
    let pty = match control.pane(token) {
        Some(pty) => pty,
        None => return reply(writer, failure(request, "unauthorized", "this token is not a pane of this host")),
    };
    let event = request.get("params").cloned().unwrap_or(Value::Null);
    let wait_secs = event.get("wait_secs").and_then(Value::as_u64);
    let waiting = wait_secs.is_some() && control.has_follower();

    let decision_id = if waiting {
        Some(random_token()[..16].to_string())
    } else {
        None
    };
    let forwarded = if let Some(id) = &decision_id {
        json!({ "pty": pty, "event": event, "decision_id": id })
    } else {
        json!({ "pty": pty, "event": event })
    };
    control.deliver_line(forwarded.to_string());

    if !waiting {
        return reply(
            writer,
            success(request, json!({ "accepted": true, "pty": pty })),
        );
    }

    let (tx, rx) = mpsc::channel();
    let id = decision_id.clone().unwrap();
    control.register_decision(id.clone(), tx);
    reply(
        writer,
        success(request, json!({ "accepted": true, "held": true, "pty": pty })),
    )?;

    let wait = Duration::from_secs(wait_secs.unwrap().min(600));
    let decision = rx.recv_timeout(wait).ok();
    control.discard_decision(&id);
    let final_decision = decision.unwrap_or_else(|| json!({ "behavior": "ask" }));
    reply(
        writer,
        success(request, json!({ "accepted": true, "decision": final_decision, "pty": pty })),
    )
}

fn stream_events(writer: &mut UnixStream, rx: Receiver<String>) {
    while let Ok(line) = rx.recv() {
        if writer.write_all(line.as_bytes()).and_then(|_| writer.write_all(b"\n")).is_err() {
            return;
        }
        let _ = writer.flush();
    }
}

fn success(request: &Value, result: Value) -> Value {
    json!({
        "protocol": PROTOCOL,
        "id": request.get("id").and_then(Value::as_str).unwrap_or("server"),
        "ok": true,
        "result": result,
    })
}

fn failure(request: &Value, code: &str, message: &str) -> Value {
    json!({
        "protocol": PROTOCOL,
        "id": request.get("id").and_then(Value::as_str).unwrap_or("server"),
        "ok": false,
        "error": { "code": code, "message": message },
    })
}

fn reply(writer: &mut UnixStream, value: Value) -> io::Result<()> {
    writer.write_all(value.to_string().as_bytes())?;
    writer.write_all(b"\n")?;
    writer.flush()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_token_nobody_granted_cannot_hook() {
        let control = Control::new();
        let error = control.hook("not-a-token", &json!({})).unwrap_err();
        assert_eq!(error, "unauthorized");
        assert!(!control.has_follower());
    }

    #[test]
    fn a_granted_token_maps_to_its_pty_and_only_that_pty() {
        let control = Control::new();
        control.grant(7, "seven".into());
        control.grant(8, "eight".into());
        assert_eq!(control.pane("seven"), Some(7));
        assert_eq!(control.pane("eight"), Some(8));
        assert_eq!(control.pane("nine"), None);
        assert_eq!(control.hook("seven", &json!({"k": 1})).unwrap(), 7);
        control.revoke(7);
        assert_eq!(control.pane("seven"), None);
    }

    #[test]
    fn the_queue_is_bounded_and_drops_the_oldest() {
        let control = Control::new();
        control.grant(1, "one".into());
        for i in 0..(QUEUE + 10) {
            control.hook("one", &json!({ "n": i })).unwrap();
        }
        assert_eq!(control.queue.lock().unwrap().len(), QUEUE);
        let first = control.queue.lock().unwrap().front().cloned().unwrap();
        assert!(first.contains("\"n\":10"), "{first}");
    }

    #[test]
    fn following_flushes_the_queue_before_anything_new() {
        let control = Control::new();
        control.grant(2, "two".into());
        control.hook("two", &json!({ "n": 1 })).unwrap();
        control.hook("two", &json!({ "n": 2 })).unwrap();
        let rx = control.follow();
        assert!(control.has_follower());
        assert!(control.queue.lock().unwrap().is_empty(), "the queue moves to the follower");
        let a = rx.recv().unwrap();
        let b = rx.recv().unwrap();
        assert!(a.contains("\"n\":1") && b.contains("\"n\":2"), "{a} then {b}");
        control.hook("two", &json!({ "n": 3 })).unwrap();
        assert!(rx.recv().unwrap().contains("\"n\":3"));
    }

    #[test]
    fn the_token_is_hex_and_unique() {
        let a = Control::new();
        let b = Control::new();
        assert_eq!(a.token().len(), 32);
        assert!(a.token().chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a.token(), b.token());
    }
}
