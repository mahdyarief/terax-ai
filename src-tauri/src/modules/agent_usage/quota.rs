//! Live account quota readings for Claude, Codex and agy.
//!
//! Every provider is read on its own thread so a slow one never holds up
//! another, and no lock of a workspace or usage ledger is held while waiting.
//! Only the numbers are cached; the Claude token stays in memory for the one
//! request and is never logged, stored or returned.

use std::collections::HashMap;
use std::ffi::OsString;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};

use super::{inventory, timestamp_ms};

const CLAUDE_ENDPOINT: &str = "https://api.anthropic.com/api/oauth/usage";
const CLAUDE_TIMEOUT: Duration = Duration::from_secs(10);
const CODEX_TIMEOUT: Duration = Duration::from_secs(10);
const AGY_VERSION_TIMEOUT: Duration = Duration::from_secs(5);
const AGY_USAGE_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_HTTP_BYTES: usize = 512 * 1024;
const MAX_AGY_OUTPUT: usize = 512 * 1024;
const MAX_WINDOWS: usize = 8;
const REUSE_MS: u64 = 5 * 60 * 1000;
const REFRESH_GAP_MS: u64 = 60 * 1000;
const RATE_HOLD_MS: u64 = 15 * 60 * 1000;

pub(super) const CLAUDE_EXPIRED: &str =
    "Claude's login has expired. Open Claude once to renew it.";
pub(super) const CLAUDE_SIGNED_OUT: &str =
    "Claude is not signed in with a Claude account, so there is no quota to show.";
pub(super) const CLAUDE_RATE_LIMITED: &str =
    "Claude's quota is rate limited right now. Try again later.";
pub(super) const CLAUDE_TIMEOUT_NOTE: &str = "Claude did not answer in time.";
pub(super) const CLAUDE_GARBAGE: &str = "Claude's quota reply could not be read.";
pub(super) const CLAUDE_NETWORK: &str = "Claude's quota could not be reached.";
pub(super) const CODEX_TIMEOUT_NOTE: &str = "Codex did not answer in time.";
pub(super) const CODEX_FAILED: &str = "Codex did not report its quota.";
pub(super) const AGY_UPDATE: &str = "Update agy to see its quota.";
pub(super) const AGY_TIMEOUT_NOTE: &str = "agy did not answer in time.";
pub(super) const AGY_FAILED: &str = "agy did not report its quota.";

const AGY_MIN_USAGE_VERSION: &str = "1.1.11";
const AGY_MIN_SUBCOMMAND_VERSION: &str = "1.5.22";

#[derive(Clone)]
pub(super) struct Deps {
    pub home: Option<PathBuf>,
    pub path_env: Option<OsString>,
    pub config_dir: Option<PathBuf>,
    pub claude_endpoint: String,
    pub claude_timeout: Duration,
    pub codex_timeout: Duration,
    pub agy_version_timeout: Duration,
    pub agy_timeout: Duration,
}

impl Deps {
    pub(super) fn for_home(home: Option<&Path>) -> Self {
        let config_dir = std::env::var_os("CLAUDE_CONFIG_DIR")
            .filter(|value| !value.is_empty())
            .map(PathBuf::from);
        Self {
            home: home.map(Path::to_path_buf),
            path_env: std::env::var_os("PATH"),
            config_dir,
            claude_endpoint: CLAUDE_ENDPOINT.to_string(),
            claude_timeout: CLAUDE_TIMEOUT,
            codex_timeout: CODEX_TIMEOUT,
            agy_version_timeout: AGY_VERSION_TIMEOUT,
            agy_timeout: AGY_USAGE_TIMEOUT,
        }
    }

    fn dirs(&self) -> Vec<PathBuf> {
        inventory::trusted_paths(self.path_env.clone(), self.home.as_deref())
    }

    fn key(&self, provider: &str) -> String {
        format!(
            "{provider}\0{}\0{}\0{}",
            self.home
                .as_ref()
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_default(),
            self.config_dir
                .as_ref()
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_default(),
            self.claude_endpoint
        )
    }
}

#[derive(Clone, Debug)]
pub(super) struct Reading {
    pub quotas: Vec<Value>,
    pub note: Option<String>,
    pub pending: bool,
}

#[derive(Clone)]
struct Stored {
    quotas: Vec<Value>,
    note: Option<String>,
    at: u64,
}

#[derive(Clone)]
enum Hold {
    Until(u64),
    Cred(String),
}

#[derive(Default)]
struct Slot {
    reading: Option<Stored>,
    last_attempt: Option<u64>,
    hold: Option<Hold>,
    in_flight: bool,
}

static STATE: OnceLock<Mutex<HashMap<String, Slot>>> = OnceLock::new();

fn state() -> &'static Mutex<HashMap<String, Slot>> {
    STATE.get_or_init(|| Mutex::new(HashMap::new()))
}

#[cfg(test)]
static TEST_DEPS: Mutex<Option<Deps>> = Mutex::new(None);

#[cfg(test)]
pub(super) fn set_test_deps(deps: Deps) {
    *TEST_DEPS.lock().unwrap() = Some(deps);
}

#[cfg(test)]
pub(super) fn clear_test_deps() {
    *TEST_DEPS.lock().unwrap() = None;
}

/// Production entry point called from the usage snapshot path.
pub(super) fn reading(provider: &str, force: bool, home: Option<&Path>, now: u64) -> Reading {
    #[cfg(test)]
    if let Some(deps) = TEST_DEPS.lock().ok().and_then(|guard| guard.clone()) {
        return reading_with(&deps, provider, force, now);
    }
    let deps = Deps::for_home(home);
    reading_with(&deps, provider, force, now)
}

pub(super) fn reading_with(deps: &Deps, provider: &str, force: bool, now: u64) -> Reading {
    let provider = provider.trim().to_ascii_lowercase();
    let key = deps.key(&provider);
    let mut guard = state().lock().unwrap_or_else(|e| e.into_inner());

    // A credential-scoped hold lifts only once the credentials change.
    let credential_hold = matches!(guard.get(&key).and_then(|s| s.hold.as_ref()), Some(Hold::Cred(_)));
    if credential_hold {
        let denied = match guard.get(&key).and_then(|s| s.hold.as_ref()) {
            Some(Hold::Cred(stamp)) => stamp.clone(),
            _ => String::new(),
        };
        drop(guard);
        let current = claude_cred_stamp(deps);
        guard = state().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(slot) = guard.get_mut(&key) {
            if current.as_deref() != Some(denied.as_str()) {
                slot.hold = None;
            }
        }
    }

    let slot = guard.entry(key.clone()).or_default();
    if slot.in_flight {
        return view(slot, true);
    }
    let held = match &slot.hold {
        Some(Hold::Until(until)) if now < *until => true,
        Some(Hold::Cred(_)) => true,
        _ => false,
    };
    if held {
        return view(slot, false);
    }
    if let Some(reading) = &slot.reading {
        let fresh = now.saturating_sub(reading.at) < REUSE_MS;
        if !force && fresh {
            return view(slot, false);
        }
    }
    if force
        && slot
            .last_attempt
            .is_some_and(|attempted| now.saturating_sub(attempted) < REFRESH_GAP_MS)
    {
        return view(slot, false);
    }

    slot.in_flight = true;
    slot.last_attempt = Some(now);
    let previous = slot.reading.clone();
    drop(guard);

    let deps_cloned = deps.clone();
    let key_cloned = key;
    let provider_cloned = provider;
    std::thread::spawn(move || {
        let (reading, hold) = fetch(&provider_cloned, &deps_cloned, now);
        let mut guard = state().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(slot) = guard.get_mut(&key_cloned) {
            slot.reading = Some(reading);
            slot.hold = hold;
            slot.in_flight = false;
        }
    });

    Reading {
        quotas: previous.as_ref().map(|r| r.quotas.clone()).unwrap_or_default(),
        note: previous.and_then(|r| r.note),
        pending: true,
    }
}

fn view(slot: &Slot, pending: bool) -> Reading {
    Reading {
        quotas: slot
            .reading
            .as_ref()
            .map(|r| r.quotas.clone())
            .unwrap_or_default(),
        note: slot.reading.as_ref().and_then(|r| r.note.clone()),
        pending,
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Window {
    window_minutes: u64,
    used_percent: f64,
    resets_at: Option<u64>,
    at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    label: Option<String>,
}

fn stored_windows(windows: Vec<Window>, at: u64) -> Stored {
    let limits = windows.into_iter().take(MAX_WINDOWS);
    let quotas: Vec<Value> = limits
        .into_iter()
        .filter_map(|window| serde_json::to_value(window).ok())
        .collect();
    Stored {
        note: if quotas.is_empty() {
            Some("No quota was reported.".to_string())
        } else {
            None
        },
        quotas,
        at,
    }
}

fn failure(note: &str, at: u64) -> Stored {
    Stored {
        quotas: Vec::new(),
        note: Some(note.to_string()),
        at,
    }
}

fn fetch(provider: &str, deps: &Deps, now: u64) -> (Stored, Option<Hold>) {
    match provider {
        "claude" => fetch_claude(deps, now),
        "codex" => (fetch_codex(deps, now), None),
        "agy" => (fetch_agy(deps, now), None),
        _ => (failure("No quota is available for this provider.", now), None),
    }
}

// ---------------------------------------------------------------------------
// Claude

fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hasher
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn claude_config_dir(deps: &Deps) -> Option<PathBuf> {
    deps.config_dir
        .clone()
        .or_else(|| deps.home.as_ref().map(|home| home.join(".claude")))
}

fn claude_credentials_path(deps: &Deps) -> Option<PathBuf> {
    Some(claude_config_dir(deps)?.join(".credentials.json"))
}

#[cfg(target_os = "macos")]
fn read_claude_keychain() -> Option<String> {
    let output = Command::new("/usr/bin/security")
        .args([
            "find-generic-password",
            "-s",
            "Claude Code-credentials",
            "-w",
        ])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8(output.stdout).ok()?;
    let trimmed = text.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

fn claude_raw_credentials(deps: &Deps) -> Option<String> {
    #[cfg(target_os = "macos")]
    if let Some(text) = read_claude_keychain() {
        return Some(text);
    }
    let path = claude_credentials_path(deps)?;
    let Ok(bytes) = std::fs::read(&path) else {
        return None;
    };
    if bytes.len() > 1024 * 1024 {
        return None;
    }
    String::from_utf8(bytes).ok()
}

fn claude_cred_stamp(deps: &Deps) -> Option<String> {
    claude_raw_credentials(deps).map(|raw| sha256_hex(raw.as_bytes()))
}

fn parse_claude_credentials(raw: &str) -> Option<(String, Option<u64>)> {
    let text = raw.trim_start_matches('\u{feff}');
    let value: Value = serde_json::from_str(text).ok()?;
    let oauth = value.get("claudeAiOauth")?;
    let token = oauth.get("accessToken").and_then(Value::as_str)?.trim();
    if token.is_empty() {
        return None;
    }
    let expires_at = oauth
        .get("expiresAt")
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite() && *value > 0.0)
        .map(|value| value as u64);
    Some((token.to_string(), expires_at))
}

enum Http {
    Body(Vec<u8>),
    Status(u16, Option<String>),
    Garbage,
    Timeout,
    Network,
}

fn http_get_claude(deps: &Deps, token: &str) -> Http {
    let endpoint = deps.claude_endpoint.clone();
    let timeout = deps.claude_timeout;
    let token = token.to_string();
    let future = async move {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let client = match reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(timeout)
            .build()
        {
            Ok(client) => client,
            Err(_) => return Http::Network,
        };
        let response = match client
            .get(&endpoint)
            .header(reqwest::header::AUTHORIZATION, format!("Bearer {token}"))
            .header("anthropic-beta", "oauth-2025-04-20")
            .header(reqwest::header::ACCEPT, "application/json")
            .send()
            .await
        {
            Ok(response) => response,
            Err(error) => {
                return if error.is_timeout() {
                    Http::Timeout
                } else {
                    Http::Network
                }
            }
        };
        if !response.status().is_success() {
            let retry = response
                .headers()
                .get(reqwest::header::RETRY_AFTER)
                .and_then(|value| value.to_str().ok())
                .map(str::to_string);
            return Http::Status(response.status().as_u16(), retry);
        }
        let mut response = response;
        let mut bytes = Vec::new();
        loop {
            match response.chunk().await {
                Ok(Some(chunk)) => {
                    if bytes.len().saturating_add(chunk.len()) > MAX_HTTP_BYTES {
                        return Http::Garbage;
                    }
                    bytes.extend_from_slice(&chunk);
                }
                Ok(None) => break,
                Err(error) => {
                    return if error.is_timeout() {
                        Http::Timeout
                    } else {
                        Http::Network
                    }
                }
            }
        }
        Http::Body(bytes)
    };
    tauri::async_runtime::block_on(future)
}

fn fetch_claude(deps: &Deps, now: u64) -> (Stored, Option<Hold>) {
    let Some(raw) = claude_raw_credentials(deps) else {
        return (failure(CLAUDE_SIGNED_OUT, now), None);
    };
    let stamp = sha256_hex(raw.as_bytes());
    let Some((token, expires_at)) = parse_claude_credentials(&raw) else {
        return (failure(CLAUDE_SIGNED_OUT, now), None);
    };
    drop(raw);
    if expires_at.is_some_and(|expires| expires <= now) {
        return (
            failure(CLAUDE_EXPIRED, now),
            Some(Hold::Cred(stamp)),
        );
    }
    match http_get_claude(deps, &token) {
        Http::Timeout => (failure(CLAUDE_TIMEOUT_NOTE, now), None),
        Http::Network => (failure(CLAUDE_NETWORK, now), None),
        Http::Status(status, _retry_after) if status == 401 || status == 403 => (
            failure(CLAUDE_EXPIRED, now),
            Some(Hold::Cred(stamp)),
        ),
        Http::Status(429, retry_after) => {
            let wait_ms = retry_after
                .as_deref()
                .and_then(parse_retry_after_ms)
                .unwrap_or(RATE_HOLD_MS);
            let mut result = failure(CLAUDE_RATE_LIMITED, now);
            result.at = now.saturating_sub(REUSE_MS);
            (result, Some(Hold::Until(now.saturating_add(wait_ms))))
        }
        Http::Status(_, _) | Http::Garbage => (failure(CLAUDE_GARBAGE, now), None),
        Http::Body(bytes) => {
            let Ok(value) = serde_json::from_slice::<Value>(&bytes) else {
                return (failure(CLAUDE_GARBAGE, now), None);
            };
            let Some(windows) = map_claude_usage(&value, now) else {
                return (failure(CLAUDE_GARBAGE, now), None);
            };
            if windows.is_empty() {
                return (failure("Claude reported no quota.", now), None);
            }
            (stored_windows(windows, now), None)
        }
    }
}

fn parse_retry_after_ms(value: &str) -> Option<u64> {
    let seconds = value.trim().parse::<f64>().ok()?;
    if !seconds.is_finite() || seconds <= 0.0 {
        return None;
    }
    Some((seconds * 1000.0).round().min(u64::MAX as f64) as u64)
}

fn parse_resets_at(value: &Value) -> Option<u64> {
    match value {
        Value::Number(number) => parse_reset_number(number.as_f64()?),
        Value::String(text) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                return None;
            }
            if let Ok(number) = trimmed.parse::<f64>() {
                return parse_reset_number(number);
            }
            timestamp_ms(trimmed).filter(|ms| *ms > 0)
        }
        _ => None,
    }
}

fn parse_reset_number(number: f64) -> Option<u64> {
    if !number.is_finite() || number <= 0.0 {
        return None;
    }
    if number > 10_000_000_000.0 {
        Some(number as u64)
    } else {
        Some((number * 1000.0) as u64)
    }
}

fn map_claude_window(
    raw: Option<&Value>,
    window_minutes: u64,
    label: Option<&str>,
    at: u64,
) -> Option<Window> {
    let object = raw?.as_object()?;
    let percent = object
        .get("utilization")
        .and_then(Value::as_f64)
        .or_else(|| object.get("used_percentage").and_then(Value::as_f64))?;
    if !percent.is_finite() {
        return None;
    }
    Some(Window {
        window_minutes,
        used_percent: percent.clamp(0.0, 100.0),
        resets_at: object.get("resets_at").and_then(parse_resets_at),
        at,
        label: label.map(str::to_string),
    })
}

fn map_claude_fable(object: &serde_json::Map<String, Value>, at: u64) -> Option<Window> {
    let scoped = object
        .get("limits")
        .and_then(Value::as_array)
        .and_then(|limits| {
            limits.iter().find(|limit| {
                let Some(limit) = limit.as_object() else {
                    return false;
                };
                let kind_ok = limit.get("kind").and_then(Value::as_str) == Some("weekly_scoped");
                let percent_ok = limit
                    .get("percent")
                    .and_then(Value::as_f64)
                    .is_some_and(f64::is_finite);
                let model_ok = limit
                    .get("scope")
                    .and_then(|scope| scope.pointer("/model/display_name"))
                    .and_then(Value::as_str)
                    .is_some_and(|name| name.trim().eq_ignore_ascii_case("fable"));
                kind_ok && percent_ok && model_ok
            })
        });
    if let Some(limit) = scoped {
        let percent = limit.get("percent").and_then(Value::as_f64)?;
        if percent.is_finite() {
            return Some(Window {
                window_minutes: 10080,
                used_percent: percent.clamp(0.0, 100.0),
                resets_at: limit.get("resets_at").and_then(parse_resets_at),
                at,
                label: Some("Fable".to_string()),
            });
        }
    }
    for key in ["fable_weekly", "fable_seven_day", "seven_day_fable"] {
        if let Some(window) = map_claude_window(object.get(key), 10080, Some("Fable"), at) {
            return Some(window);
        }
    }
    None
}

fn map_claude_usage(value: &Value, at: u64) -> Option<Vec<Window>> {
    let object = value.as_object()?;
    let mut windows = Vec::new();
    if let Some(window) = map_claude_window(object.get("five_hour"), 300, None, at) {
        windows.push(window);
    }
    if let Some(window) = map_claude_window(object.get("seven_day"), 10080, None, at) {
        windows.push(window);
    }
    if let Some(window) = map_claude_fable(object, at) {
        windows.push(window);
    }
    Some(windows)
}

// ---------------------------------------------------------------------------
// Codex

fn codex_command(path: &Path, dirs: &[PathBuf]) -> Option<Command> {
    let path_env = std::env::join_paths(dirs).ok()?;
    let mut command = Command::new(path);
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env_clear()
        .env("PATH", path_env)
        .arg("app-server")
        .arg("-c")
        .arg("approval_policy=\"never\"")
        .arg("-c")
        .arg("sandbox_mode=\"read-only\"");
    for key in [
        "HOME",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "CODEX_HOME",
        "XDG_CONFIG_HOME",
    ] {
        if let Some(value) = std::env::var_os(key) {
            if !value.is_empty() {
                command.env(key, value);
            }
        }
    }
    if let Some(parent) = path.parent() {
        command.current_dir(parent);
    }
    Some(command)
}

fn kill_child(child: &mut Child, pid: u32) {
    #[cfg(unix)]
    unsafe {
        libc::kill(-(pid as libc::pid_t), libc::SIGKILL);
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn codex_send(stdin: &mut impl Write, message: &Value) {
    let _ = writeln!(stdin, "{message}");
    let _ = stdin.flush();
}

fn fetch_codex(deps: &Deps, now: u64) -> Stored {
    let dirs = deps.dirs();
    let Some(path) = inventory::find_tool("codex", &dirs, deps.home.as_deref()) else {
        return failure(CODEX_FAILED, now);
    };
    let Some(mut command) = codex_command(&path, &dirs) else {
        return failure(CODEX_FAILED, now);
    };
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let Ok(mut child) = command.spawn() else {
        return failure(CODEX_FAILED, now);
    };
    let pid = child.id();
    let (Some(mut stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
        kill_child(&mut child, pid);
        return failure(CODEX_FAILED, now);
    };
    let (sender, receiver) = mpsc::channel::<String>();
    std::thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines() {
            match line {
                Ok(line) => {
                    if sender.send(line).is_err() {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    });

    let deadline = Instant::now() + deps.codex_timeout;
    let init = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": { "clientInfo": { "name": "terax", "version": "1.0.0" } }
    });
    codex_send(&mut stdin, &init);

    let mut initialized = false;
    let mut result: Option<Value> = None;
    let mut timed_out = false;
    loop {
        let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
            timed_out = true;
            break;
        };
        match receiver.recv_timeout(remaining) {
            Ok(line) => {
                let Ok(message) = serde_json::from_str::<Value>(line.trim()) else {
                    continue;
                };
                let Some(id) = message.get("id").and_then(Value::as_u64) else {
                    continue;
                };
                if message.get("error").is_some() {
                    break;
                }
                if id == 1 {
                    initialized = true;
                    codex_send(
                        &mut stdin,
                        &json!({ "jsonrpc": "2.0", "method": "initialized", "params": {} }),
                    );
                    codex_send(
                        &mut stdin,
                        &json!({
                            "jsonrpc": "2.0",
                            "id": 2,
                            "method": "account/rateLimits/read",
                            "params": {}
                        }),
                    );
                } else if id == 2 && initialized {
                    result = message.get("result").cloned();
                    break;
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                timed_out = true;
                break;
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    drop(stdin);
    kill_child(&mut child, pid);

    if timed_out {
        return failure(CODEX_TIMEOUT_NOTE, now);
    }
    let Some(result) = result else {
        return failure(CODEX_FAILED, now);
    };
    let windows = map_codex_usage(&result, now);
    if windows.is_empty() {
        return failure(CODEX_FAILED, now);
    }
    stored_windows(windows, now)
}

fn codex_duration_kind(raw: &Value) -> Option<u8> {
    let minutes = raw.get("windowDurationMins").and_then(Value::as_f64)?;
    if !minutes.is_finite() {
        return None;
    }
    if (minutes - 300.0).abs() <= 1.0 {
        Some(0)
    } else if (minutes - 10080.0).abs() <= 1.0 {
        Some(1)
    } else {
        None
    }
}

fn codex_usable(raw: Option<&Value>) -> Option<&Value> {
    let raw = raw?;
    raw.get("usedPercent")
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite())
        .map(|_| raw)
}

fn map_codex_window(raw: &Value, window_minutes: u64, at: u64) -> Option<Window> {
    let percent = raw.get("usedPercent").and_then(Value::as_f64)?;
    if !percent.is_finite() {
        return None;
    }
    Some(Window {
        window_minutes,
        used_percent: percent.clamp(0.0, 100.0),
        resets_at: raw.get("resetsAt").and_then(parse_resets_at),
        at,
        label: None,
    })
}

fn map_codex_usage(result: &Value, at: u64) -> Vec<Window> {
    let limits = match result.get("rateLimits").and_then(Value::as_object) {
        Some(limits) => limits,
        None => return Vec::new(),
    };
    let primary = codex_usable(limits.get("primary"));
    let secondary = codex_usable(limits.get("secondary"));
    let mut session: Option<&Value> = None;
    let mut weekly: Option<&Value> = None;
    for window in [primary, secondary].into_iter().flatten() {
        match codex_duration_kind(window) {
            Some(0) if session.is_none() => session = Some(window),
            Some(1) if weekly.is_none() => weekly = Some(window),
            Some(_) => {}
            None => {}
        }
    }
    if session.is_none() {
        if let Some(primary) = primary {
            if codex_duration_kind(primary).is_none() {
                session = Some(primary);
            }
        }
    }
    if weekly.is_none() {
        if let Some(secondary) = secondary {
            if codex_duration_kind(secondary).is_none() {
                weekly = Some(secondary);
            }
        }
    }
    let mut windows = Vec::new();
    if let Some(window) = session.and_then(|raw| map_codex_window(raw, 300, at)) {
        windows.push(window);
    }
    if let Some(window) = weekly.and_then(|raw| map_codex_window(raw, 10080, at)) {
        windows.push(window);
    }
    windows
}

// ---------------------------------------------------------------------------
// agy

fn parse_version_parts(version: &str) -> Vec<u64> {
    version
        .trim()
        .split('.')
        .map_while(|part| part.parse::<u64>().ok())
        .collect()
}

fn version_at_least(version: &str, minimum: &str) -> bool {
    let found = parse_version_parts(version);
    let needed = parse_version_parts(minimum);
    if found.is_empty() || needed.is_empty() {
        return false;
    }
    for index in 0..found.len().max(needed.len()) {
        let left = found.get(index).copied().unwrap_or(0);
        let right = needed.get(index).copied().unwrap_or(0);
        if left != right {
            return left > right;
        }
    }
    true
}

fn agy_usage_args(version: &str) -> Option<&'static [&'static str]> {
    if !version_at_least(version, AGY_MIN_USAGE_VERSION) {
        return None;
    }
    if version_at_least(version, AGY_MIN_SUBCOMMAND_VERSION) {
        Some(&["usage", "--output-format", "json"])
    } else {
        Some(&[
            "-p",
            "/usage",
            "--output-format",
            "json",
            "--print-timeout",
            "20s",
        ])
    }
}

fn fetch_agy(deps: &Deps, now: u64) -> Stored {
    let dirs = deps.dirs();
    let Some(path) = inventory::find_tool("agy", &dirs, deps.home.as_deref()) else {
        return failure(AGY_FAILED, now);
    };
    let Some((0, stdout, stderr)) = inventory::run_command(
        &path,
        &dirs,
        &["--version"],
        deps.agy_version_timeout,
        1024,
        &[],
    ) else {
        // Cannot prove the CLI answers without a model turn, so do not ask.
        return failure(AGY_UPDATE, now);
    };
    let version_text = if stdout.trim().is_empty() {
        stderr
    } else {
        stdout
    };
    let Some(version) = inventory::parse_version(&version_text) else {
        return failure(AGY_UPDATE, now);
    };
    let Some(args) = agy_usage_args(&version) else {
        return failure(AGY_UPDATE, now);
    };
    let env = [
        ("AGY_CLI_DISABLE_AUTO_UPDATE", "true"),
        ("NO_UPDATE_NOTIFIER", "1"),
    ];
    let Some((_, stdout, _)) =
        inventory::run_command(&path, &dirs, args, deps.agy_timeout, MAX_AGY_OUTPUT, &env)
    else {
        return failure(AGY_TIMEOUT_NOTE, now);
    };
    let Some(windows) = parse_agy_stdout(&stdout, now) else {
        return failure(AGY_FAILED, now);
    };
    if windows.is_empty() {
        return failure("agy reported no quota.", now);
    }
    stored_windows(windows, now)
}

fn parse_agy_stdout(stdout: &str, at: u64) -> Option<Vec<Window>> {
    for line in stdout.lines() {
        let trimmed = line.trim();
        if !trimmed.starts_with('{') {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        if let Some(windows) = map_agy_envelope(&value, at) {
            return Some(windows);
        }
    }
    None
}

fn map_agy_envelope(value: &Value, at: u64) -> Option<Vec<Window>> {
    if value.get("status").and_then(Value::as_str) != Some("SUCCESS") {
        return None;
    }
    let command = value.get("command")?.as_object()?;
    if command.get("name").and_then(Value::as_str) != Some("usage") {
        return None;
    }
    let data = command.get("data")?.as_object()?;
    let groups = data.get("groups")?.as_array()?;
    let mut windows = Vec::new();
    for group in groups {
        let Some(group) = group.as_object() else {
            continue;
        };
        let group_name = group
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        let Some(buckets) = group.get("buckets").and_then(Value::as_array) else {
            continue;
        };
        let enabled: Vec<&Value> = buckets
            .iter()
            .filter(|bucket| bucket.get("disabled").and_then(Value::as_bool) != Some(true))
            .collect();
        for bucket in enabled.iter() {
            let fraction = bucket
                .get("remaining_fraction")
                .and_then(Value::as_f64)
                .filter(|value| value.is_finite());
            let Some(fraction) = fraction else {
                continue;
            };
            let window = match bucket.get("window").and_then(Value::as_str) {
                Some("5h") => 300,
                Some("weekly") => 10080,
                _ => continue,
            };
            let percent = ((1.0 - fraction) * 100.0).round().clamp(0.0, 100.0);
            let resets_at = bucket.get("reset_time").and_then(parse_resets_at);
            let bucket_name = bucket
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let label = if enabled.len() > 1 && !bucket_name.is_empty() && !group_name.is_empty() {
                format!("{group_name} · {bucket_name}")
            } else if !group_name.is_empty() {
                group_name.to_string()
            } else {
                bucket_name.to_string()
            };
            let label = (!label.is_empty()).then_some(label);
            windows.push(Window {
                window_minutes: window,
                used_percent: percent,
                resets_at,
                at,
                label,
            });
            if windows.len() >= MAX_WINDOWS {
                return Some(windows);
            }
        }
    }
    Some(windows)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::thread;

    static NEXT: AtomicU64 = AtomicU64::new(0);

    fn temp_home(tag: &str) -> PathBuf {
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "terax-quota-{}-{tag}-{id}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_file(path: &Path, contents: &str) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, contents).unwrap();
    }

    fn write_script(path: &Path, body: &str) {
        write_file(path, &format!("#!/bin/sh\n{body}\n"));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
        }
    }

    fn credential(token: &str, expires_at: u64) -> String {
        json!({
            "claudeAiOauth": { "accessToken": token, "expiresAt": expires_at }
        })
        .to_string()
    }

    fn config(home: &Path, endpoint: &str) -> Deps {
        Deps {
            home: Some(home.to_path_buf()),
            path_env: None,
            config_dir: None,
            claude_endpoint: endpoint.to_string(),
            claude_timeout: Duration::from_millis(400),
            codex_timeout: Duration::from_millis(500),
            agy_version_timeout: Duration::from_millis(400),
            agy_timeout: Duration::from_millis(500),
        }
    }

    struct Server {
        url: String,
        requests: Arc<Mutex<Vec<String>>>,
        count: Arc<AtomicUsize>,
        stop: Arc<AtomicBool>,
    }

    type HttpReply = (u16, Vec<(String, String)>, String, u64);

    impl Server {
        fn start(responses: Vec<HttpReply>) -> Self {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            listener.set_nonblocking(true).unwrap();
            let address = listener.local_addr().unwrap();
            let requests = Arc::new(Mutex::new(Vec::new()));
            let count = Arc::new(AtomicUsize::new(0));
            let stop = Arc::new(AtomicBool::new(false));
            let (req_log, hits, stop_flag) =
                (Arc::clone(&requests), Arc::clone(&count), Arc::clone(&stop));
            thread::spawn(move || {
                let mut index = 0usize;
                while !stop_flag.load(Ordering::Relaxed) {
                    match listener.accept() {
                        Ok((mut stream, _)) => {
                            use std::io::Read as _;
                            use std::time::Duration as StdDuration;
                            let _ = stream.set_read_timeout(Some(StdDuration::from_millis(500)));
                            let mut buffer = Vec::new();
                            let mut chunk = [0u8; 1024];
                            while !buffer.windows(4).any(|w| w == b"\r\n\r\n") {
                                match stream.read(&mut chunk) {
                                    Ok(0) | Err(_) => break,
                                    Ok(n) => buffer.extend_from_slice(&chunk[..n]),
                                }
                            }
                            let request = String::from_utf8_lossy(&buffer).to_lowercase();
                            hits.fetch_add(1, Ordering::SeqCst);
                            req_log.lock().unwrap().push(request);
                            let Some(response) = responses.get(index) else {
                                break;
                            };
                            index += 1;
                            if response.3 > 0 {
                                thread::sleep(StdDuration::from_millis(response.3));
                            }
                            let mut payload = format!(
                                "HTTP/1.1 {} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\n",
                                response.0,
                                response.2.len()
                            );
                            for (name, value) in &response.1 {
                                payload.push_str(&format!("{name}: {value}\r\n"));
                            }
                            payload.push_str("Connection: close\r\n\r\n");
                            let _ = stream.write_all(payload.as_bytes());
                            let _ = stream.write_all(response.2.as_bytes());
                            let _ = stream.flush();
                        }
                        Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(5));
                        }
                        Err(_) => break,
                    }
                }
            });
            Server {
                url: format!("http://{address}/api/oauth/usage"),
                requests,
                count,
                stop,
            }
        }

        fn count(&self) -> usize {
            self.count.load(Ordering::SeqCst)
        }

        fn requests(&self) -> Vec<String> {
            self.requests.lock().unwrap().clone()
        }
    }

    impl Drop for Server {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
            let _ = std::net::TcpStream::connect(self.url.trim_start_matches("http://").split('/').next().unwrap());
        }
    }

    fn wait_done(deps: &Deps, provider: &str, now: u64) -> Reading {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let reading = reading_with(deps, provider, false, now);
            if !reading.pending {
                return reading;
            }
            assert!(Instant::now() < deadline, "quota reading did not finish");
            thread::sleep(Duration::from_millis(5));
        }
    }

    fn assert_no_token(reading: &Reading, token: &str) {
        assert!(!format!("{reading:?}").contains(token));
        assert!(!serde_json::to_string(&reading.quotas).unwrap().contains(token));
        assert!(!format!("{:?}", reading.note).contains(token));
    }

    #[test]
    fn claude_request_headers_and_window_mapping() {
        let home = temp_home("claude-request");
        let token = "sk-ant-oat-secret-123";
        write_file(&home.join(".claude").join(".credentials.json"), &credential(token, 9_000_000_000_000));
        let body = json!({
            "five_hour": { "utilization": 42.5, "resets_at": "2027-01-15T08:00:00Z" },
            "seven_day": { "used_percentage": 10, "resets_at": 1_800_000_000u64 },
            "limits": [{
                "kind": "weekly_scoped",
                "percent": 12,
                "resets_at": 1_800_000_000u64,
                "scope": { "model": { "display_name": "Fable" } }
            }]
        })
        .to_string();
        let server = Server::start(vec![(200, vec![], body, 0)]);
        let deps = config(&home, &server.url);
        let now = 1_700_000_000_000u64;
        let reading = wait_done(&deps, "claude", now);
        assert_eq!(reading.quotas.len(), 3);
        assert_eq!(reading.quotas[0]["windowMinutes"], json!(300));
        assert_eq!(reading.quotas[0]["usedPercent"], json!(42.5));
        assert_eq!(reading.quotas[0]["resetsAt"], json!(1_800_000_000_000u64));
        assert_eq!(reading.quotas[1]["windowMinutes"], json!(10080));
        assert_eq!(reading.quotas[2]["label"], json!("Fable"));
        assert_eq!(reading.quotas[2]["usedPercent"], json!(12.0));
        assert_eq!(server.count(), 1);
        let request = &server.requests()[0];
        assert!(request.starts_with("get /api/oauth/usage http/"));
        assert!(request.contains(&format!("authorization: bearer {}", token.to_lowercase())));
        assert!(request.contains("anthropic-beta: oauth-2025-04-20"));
        assert!(request.contains("accept: application/json"));
        assert_no_token(&reading, token);
        let stored = fs::read_to_string(home.join(".claude").join(".credentials.json")).unwrap();
        assert!(stored.contains(token));
        drop(server);
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn claude_mapping_missing_null_and_out_of_range() {
        let at = 1234u64;
        let value = json!({
            "five_hour": null,
            "seven_day": { "utilization": 150, "resets_at": -5 },
            "fable_weekly": { "utilization": -20, "resets_at": "not-a-date" },
            "limits": [{ "kind": "weekly_scoped", "percent": null }]
        });
        let windows = map_claude_usage(&value, at).unwrap();
        assert_eq!(windows.len(), 2);
        assert_eq!(windows[0].window_minutes, 10080);
        assert_eq!(windows[0].used_percent, 100.0);
        assert_eq!(windows[0].resets_at, None);
        assert_eq!(windows[1].label.as_deref(), Some("Fable"));
        assert_eq!(windows[1].used_percent, 0.0);
        assert_eq!(windows[1].resets_at, None);

        let empty = map_claude_usage(&json!({ "five_hour": {}, "seven_day": null }), at).unwrap();
        assert!(empty.is_empty());
    }

    #[test]
    fn claude_expired_and_refused_holds_until_credentials_change() {
        let home = temp_home("claude-expired");
        let token = "token-expired-abc";
        write_file(&home.join(".claude").join(".credentials.json"), &credential(token, 9_000_000_000_000));
        let server = Server::start(vec![
            (401, vec![], String::new(), 0),
            (
                200,
                vec![],
                json!({ "five_hour": { "utilization": 5 } }).to_string(),
                0,
            ),
        ]);
        let deps = config(&home, &server.url);
        let now = 1_700_000_000_000u64;
        let reading = wait_done(&deps, "claude", now);
        assert_eq!(reading.note.as_deref(), Some(CLAUDE_EXPIRED));

        // While the credentials file is unchanged the refused token causes no new request.
        let held = reading_with(&deps, "claude", true, now + 600_000);
        assert_eq!(held.note.as_deref(), Some(CLAUDE_EXPIRED));
        assert!(!held.pending);
        assert_eq!(server.count(), 1);

        // Renewed credentials lift the hold and are fetched with the new token.
        let fresh = "token-renewed-xyz";
        write_file(&home.join(".claude").join(".credentials.json"), &credential(fresh, 9_000_000_000_000));
        let retried = reading_with(&deps, "claude", false, now + 700_000);
        assert!(retried.pending);
        let done = wait_done(&deps, "claude", now + 700_001);
        assert_eq!(done.quotas[0]["usedPercent"], json!(5.0));
        assert_eq!(server.count(), 2);
        assert!(server.requests()[1].contains(&format!("bearer {}", fresh.to_lowercase())));
        assert_no_token(&done, token);
        assert_no_token(&done, fresh);

        // Locally expired token never reaches the server.
        let local = temp_home("claude-local-expired");
        write_file(&local.join(".claude").join(".credentials.json"), &credential("tok", 1_000));
        let local_deps = config(&local, &server.url);
        let expired = wait_done(&local_deps, "claude", now);
        assert_eq!(expired.note.as_deref(), Some(CLAUDE_EXPIRED));
        assert_eq!(server.count(), 2);
        let _ = fs::remove_dir_all(&home);
        let _ = fs::remove_dir_all(&local);
    }

    #[test]
    fn claude_rate_limit_timeout_garbage_and_signed_out() {
        let now = 1_700_000_000_000u64;

        // 429 waits for Retry-After before asking again.
        let home = temp_home("claude-429");
        write_file(&home.join(".claude").join(".credentials.json"), &credential("t429", 9_000_000_000_000));
        let server = Server::start(vec![
            (429, vec![("Retry-After".into(), "2".into())], "{}".into(), 0),
            (200, vec![], json!({ "five_hour": { "utilization": 7 } }).to_string(), 0),
        ]);
        let deps = config(&home, &server.url);
        let limited = wait_done(&deps, "claude", now);
        assert_eq!(limited.note.as_deref(), Some(CLAUDE_RATE_LIMITED));
        assert_eq!(server.count(), 1);
        let during = reading_with(&deps, "claude", false, now + 1_000);
        assert_eq!(during.note.as_deref(), Some(CLAUDE_RATE_LIMITED));
        assert!(!during.pending);
        assert_eq!(server.count(), 1);
        let after = reading_with(&deps, "claude", false, now + 2_000);
        assert!(after.pending);
        let recovered = wait_done(&deps, "claude", now + 2_001);
        assert_eq!(recovered.quotas[0]["usedPercent"], json!(7.0));

        // Timeout maps to a fixed sentence and never raw detail.
        let slow = Server::start(vec![(200, vec![], "{}".into(), 1_500)]);
        let timeout_home = temp_home("claude-timeout");
        write_file(&timeout_home.join(".claude").join(".credentials.json"), &credential("tt", 9_000_000_000_000));
        let mut timeout_deps = config(&timeout_home, &slow.url);
        timeout_deps.claude_timeout = Duration::from_millis(120);
        let timed = wait_done(&timeout_deps, "claude", now);
        assert_eq!(timed.note.as_deref(), Some(CLAUDE_TIMEOUT_NOTE));

        // Garbage 200 body maps to a fixed sentence.
        let garbage = Server::start(vec![(200, vec![], "not json at all".into(), 0)]);
        let garbage_home = temp_home("claude-garbage");
        write_file(&garbage_home.join(".claude").join(".credentials.json"), &credential("tg", 9_000_000_000_000));
        let garbage_deps = config(&garbage_home, &garbage.url);
        let bad = wait_done(&garbage_deps, "claude", now);
        assert_eq!(bad.note.as_deref(), Some(CLAUDE_GARBAGE));

        // No credentials file and an API-key-only record both say signed out, with no request.
        let none_home = temp_home("claude-none");
        let none_server = Server::start(vec![(200, vec![], "{}".into(), 0)]);
        let none_deps = config(&none_home, &none_server.url);
        let signed_out = wait_done(&none_deps, "claude", now);
        assert_eq!(signed_out.note.as_deref(), Some(CLAUDE_SIGNED_OUT));
        assert_eq!(none_server.count(), 0);
        write_file(&none_home.join(".claude").join(".credentials.json"), "{\"claudeAiOauth\":{}}");
        let api_key = wait_done(&none_deps, "claude", now);
        assert_eq!(api_key.note.as_deref(), Some(CLAUDE_SIGNED_OUT));
        assert_eq!(none_server.count(), 0);
        let _ = fs::remove_dir_all(&none_home);
        let _ = fs::remove_dir_all(&home);
        let _ = fs::remove_dir_all(&timeout_home);
        let _ = fs::remove_dir_all(&garbage_home);
    }

    #[test]
    fn claude_redirects_are_not_followed() {
        let home = temp_home("claude-redirect");
        write_file(&home.join(".claude").join(".credentials.json"), &credential("tok", 9_000_000_000_000));
        let target = Server::start(vec![(200, vec![], json!({ "five_hour": { "utilization": 1 } }).to_string(), 0)]);
        let redirector = Server::start(vec![
            (302, vec![("Location".into(), target.url.clone())], "".into(), 0)
        ]);
        let deps = config(&home, &redirector.url);
        let reading = wait_done(&deps, "claude", 1_700_000_000_000);
        assert_eq!(reading.note.as_deref(), Some(CLAUDE_GARBAGE));
        assert_eq!(redirector.count(), 1);
        assert_eq!(target.count(), 0);
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn two_callers_cause_one_request_and_refresh_is_capped() {
        let home = temp_home("claude-flight");
        write_file(&home.join(".claude").join(".credentials.json"), &credential("t", 9_000_000_000_000));
        let body = json!({ "five_hour": { "utilization": 11 } }).to_string();
        let server = Server::start(vec![
            (200, vec![], body.clone(), 150),
            (200, vec![], body, 0),
        ]);
        let deps = config(&home, &server.url);
        let now = 1_700_000_000_000u64;
        let first = reading_with(&deps, "claude", false, now);
        let second = reading_with(&deps, "claude", false, now);
        assert!(first.pending && second.pending);
        let done = wait_done(&deps, "claude", now);
        assert_eq!(done.quotas[0]["usedPercent"], json!(11.0));
        assert_eq!(server.count(), 1);

        // Forced refreshes inside a minute reuse the reading.
        let early = reading_with(&deps, "claude", true, now + 30_000);
        assert!(!early.pending);
        assert_eq!(server.count(), 1);

        // After a minute a forced refresh asks again.
        let later = reading_with(&deps, "claude", true, now + 61_000);
        assert!(later.pending);
        let _ = wait_done(&deps, "claude", now + 61_000);
        assert_eq!(server.count(), 2);
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn codex_probe_maps_windows_and_kills_child() {
        let home = temp_home("codex-ok");
        let bin = home.join(".local").join("bin");
        fs::create_dir_all(&bin).unwrap();
        let pid_file = home.join("codex.pid");
        write_script(
            &bin.join("codex"),
            &"echo \"$$\" > \"PIDFILE\"\n\
              while IFS= read -r line; do\n\
                case \"$line\" in\n\
                  *initialize*) echo '{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}' ;;\n\
                  *rateLimits/read*) echo '{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"rateLimits\":{\"primary\":{\"usedPercent\":25,\"windowDurationMins\":300,\"resetsAt\":1800000000},\"secondary\":{\"usedPercent\":60,\"windowDurationMins\":10080}}}}' ;;\n\
                esac\n\
              done"
                .replace("PIDFILE", &pid_file.to_string_lossy()),
        );
        let path_env = std::env::join_paths([bin.clone()]).unwrap();
        let mut cfg = config(&home, "http://127.0.0.1:1/unused");
        cfg.path_env = Some(path_env);
        let now = 1_700_000_000_000u64;
        let reading = wait_done(&cfg, "codex", now);
        assert_eq!(reading.quotas.len(), 2);
        assert_eq!(reading.quotas[0]["windowMinutes"], json!(300));
        assert_eq!(reading.quotas[0]["usedPercent"], json!(25.0));
        assert_eq!(reading.quotas[1]["windowMinutes"], json!(10080));
        assert_eq!(reading.quotas[1]["resetsAt"], json!(Value::Null));
        let pid: i32 = fs::read_to_string(home.join("codex.pid")).unwrap().trim().parse().unwrap();
        let gone = wait_pid_gone(pid);
        assert!(gone, "codex child {pid} is still running");
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn codex_timeout_kills_child_and_maps_sentence() {
        let home = temp_home("codex-timeout");
        let bin = home.join(".local").join("bin");
        fs::create_dir_all(&bin).unwrap();
        let pid_file = home.join("codex.pid");
        write_script(
            &bin.join("codex"),
            &"echo \"$$\" > \"PIDFILE\"\nexec /bin/sleep 30"
                .replace("PIDFILE", &pid_file.to_string_lossy()),
        );
        let path_env = std::env::join_paths([bin.clone()]).unwrap();
        let mut cfg = config(&home, "http://127.0.0.1:1/unused");
        cfg.path_env = Some(path_env);
        cfg.codex_timeout = Duration::from_millis(150);
        let started = Instant::now();
        let reading = wait_done(&cfg, "codex", 1_700_000_000_000);
        assert_eq!(reading.note.as_deref(), Some(CODEX_TIMEOUT_NOTE));
        assert!(started.elapsed() < Duration::from_secs(5));
        let pid: i32 = fs::read_to_string(home.join("codex.pid")).unwrap().trim().parse().unwrap();
        assert!(wait_pid_gone(pid), "timed out codex child {pid} is still running");
        let _ = fs::remove_dir_all(&home);
    }

    fn wait_pid_gone(pid: i32) -> bool {
        #[cfg(unix)]
        {
            let deadline = Instant::now() + Duration::from_secs(3);
            loop {
                let alive = unsafe { libc::kill(pid, 0) } == 0;
                if !alive {
                    return true;
                }
                if Instant::now() >= deadline {
                    return false;
                }
                thread::sleep(Duration::from_millis(10));
            }
        }
        #[cfg(not(unix))]
        {
            let _ = pid;
            true
        }
    }

    #[test]
    fn codex_mapping_missing_null_and_out_of_range() {
        let at = 5u64;
        let value = json!({
            "rateLimits": {
                "primary": { "usedPercent": 120, "windowDurationMins": 299, "resetsAt": 1_700_000_000 },
                "secondary": { "usedPercent": null, "windowDurationMins": 10080 },
                "individualLimit": { "remainingPercent": 50 }
            }
        });
        let windows = map_codex_usage(&value, at);
        assert_eq!(windows.len(), 1);
        assert_eq!(windows[0].window_minutes, 300);
        assert_eq!(windows[0].used_percent, 100.0);
        assert_eq!(windows[0].resets_at, Some(1_700_000_000_000));

        // Missing duration keeps legacy primary/secondary mapping.
        let legacy = json!({
            "rateLimits": {
                "primary": { "usedPercent": 30 },
                "secondary": { "usedPercent": 40 }
            }
        });
        let windows = map_codex_usage(&legacy, at);
        assert_eq!(windows.len(), 2);
        assert_eq!(windows[0].window_minutes, 300);
        assert_eq!(windows[1].window_minutes, 10080);

        let null_value = json!({ "rateLimits": null });
        assert!(map_codex_usage(&null_value, at).is_empty());
    }

    #[test]
    fn agy_old_version_is_not_called() {
        let home = temp_home("agy-old");
        let bin = home.join(".local").join("bin");
        fs::create_dir_all(&bin).unwrap();
        let log = home.join("agy.log");
        write_script(
            &bin.join("agy"),
            &"echo \"$*\" >> \"LOGFILE\"\nif [ \"$1\" = \"--version\" ]; then echo 'agy 1.1.10'; exit 0; fi\necho 'usage called'"
                .replace("LOGFILE", &log.to_string_lossy()),
        );
        let path_env = std::env::join_paths([bin.clone()]).unwrap();
        let mut cfg = config(&home, "http://127.0.0.1:1/unused");
        cfg.path_env = Some(path_env);
        let reading = wait_done(&cfg, "agy", 1_700_000_000_000);
        assert_eq!(reading.note.as_deref(), Some(AGY_UPDATE));
        let log = fs::read_to_string(home.join("agy.log")).unwrap();
        assert_eq!(log.trim(), "--version");
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn agy_version_picks_exact_arguments_and_parses_buckets() {
        let envelope = json!({
            "status": "SUCCESS",
            "command": {
                "name": "usage",
                "data": {
                    "groups": [{
                        "name": "Gemini",
                        "buckets": [
                            { "id": "gemini-weekly", "name": "Weekly", "window": "weekly", "remaining_fraction": 0.75, "reset_time": "2027-01-15T08:00:00Z" },
                            { "id": "gemini-5h", "name": "5 hour", "window": "5h", "remaining_fraction": 0.4, "reset_time": "1970-01-01T00:00:00Z" },
                            { "id": "off", "name": "Off", "window": "5h", "remaining_fraction": 0, "disabled": true }
                        ]
                    }]
                }
            }
        })
        .to_string();
        for (version, expected_args) in [
            ("1.5.22", "usage --output-format json"),
            ("1.2.0", "-p /usage --output-format json --print-timeout 20s"),
        ] {
            let home = temp_home(&format!("agy-{version}"));
            let bin = home.join(".local").join("bin");
            fs::create_dir_all(&bin).unwrap();
            let log = home.join("agy.log");
            write_script(
                &bin.join("agy"),
                &format!(
                    "echo \"$*\" >> \"LOGFILE\"\nif [ \"$1\" = \"--version\" ]; then echo 'agy {version}'; exit 0; fi\necho '{envelope}'"
                )
                .replace("LOGFILE", &log.to_string_lossy()),
            );
            let path_env = std::env::join_paths([bin.clone()]).unwrap();
            let mut cfg = config(&home, "http://127.0.0.1:1/unused");
            cfg.path_env = Some(path_env);
            let reading = wait_done(&cfg, "agy", 1_700_000_000_000);
            assert_eq!(reading.quotas.len(), 2, "version {version}: {:?}", reading.note);
            assert_eq!(reading.quotas[0]["windowMinutes"], json!(10080));
            assert_eq!(reading.quotas[0]["usedPercent"], json!(25.0));
            assert_eq!(reading.quotas[0]["resetsAt"], json!(1_800_000_000_000u64));
            assert_eq!(reading.quotas[0]["label"], json!("Gemini · Weekly"));
            assert_eq!(reading.quotas[1]["windowMinutes"], json!(300));
            assert_eq!(reading.quotas[1]["usedPercent"], json!(60.0));
            assert_eq!(reading.quotas[1]["resetsAt"], json!(Value::Null));
            let log = fs::read_to_string(home.join("agy.log")).unwrap();
            let lines: Vec<&str> = log.lines().collect();
            assert_eq!(lines[0], "--version");
            assert_eq!(lines[1], expected_args);
            let _ = fs::remove_dir_all(&home);
        }
    }

    #[test]
    fn agy_version_rule_and_missing_envelope() {
        assert!(version_at_least("1.1.11", "1.1.11"));
        assert!(!version_at_least("1.1.10", "1.1.11"));
        assert!(version_at_least("1.5.22", "1.5.22"));
        assert!(!version_at_least("1.5.21", "1.5.22"));
        assert!(version_at_least("2.0", "1.5.22"));
        assert!(agy_usage_args("1.1.10").is_none());
        assert_eq!(agy_usage_args("1.1.11"), Some(&["-p", "/usage", "--output-format", "json", "--print-timeout", "20s"][..]));
        assert_eq!(agy_usage_args("1.5.22"), Some(&["usage", "--output-format", "json"][..]));
        assert!(parse_agy_stdout("{\"status\":\"ERROR\",\"error\":\"boom\"}", 1).is_none());
        assert!(parse_agy_stdout("noise\n{\"status\":\"SUCCESS\",\"command\":{\"name\":\"usage\",\"data\":{\"groups\":[]}}}", 1).unwrap().is_empty());
    }
}
