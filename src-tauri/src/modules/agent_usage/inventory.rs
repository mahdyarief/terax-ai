//! Trusted-PATH CLI inventory for Claude Code and Codex.

use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

const PROVIDERS: [&str; 2] = ["claude", "codex"];
const VERSION_TIMEOUT: Duration = Duration::from_millis(1500);
const AUTH_TIMEOUT: Duration = Duration::from_millis(2000);
const MAX_VERSION_BYTES: usize = 512;
const MAX_AUTH_BYTES: usize = 2048;
const MAX_VERSION_CHARS: usize = 120;
const REFRESH_COOLDOWN: Duration = Duration::from_secs(10);

struct Cached {
    at: Instant,
    value: Vec<Value>,
}

pub(super) fn clients(refresh: bool) -> Vec<Value> {
    static CACHE: OnceLock<Mutex<Option<Cached>>> = OnceLock::new();
    let slot = CACHE.get_or_init(|| Mutex::new(None));
    let home = home_dir();
    let dirs = trusted_paths(std::env::var_os("PATH"), current_dir().as_deref(), home.as_deref());
    cached_refresh(slot, refresh, Instant::now(), || {
        detect(&dirs, home.as_deref(), refresh)
    })
    .unwrap_or_else(fallback)
}

fn cached_refresh(
    slot: &Mutex<Option<Cached>>,
    refresh: bool,
    now: Instant,
    compute: impl FnOnce() -> Vec<Value>,
) -> Option<Vec<Value>> {
    let mut guard = slot.lock().ok()?;
    let within_cooldown = orca_within(&guard, now);
    if guard.is_none() || (refresh && !within_cooldown) {
        let value = compute();
        *guard = Some(Cached {
            at: now,
            value: value.clone(),
        });
        return Some(value);
    }
    guard.as_ref().map(|cached| cached.value.clone())
}

fn orca_within(slot: &Option<Cached>, now: Instant) -> bool {
    matches!(slot, Some(cached) if now.saturating_duration_since(cached.at) < REFRESH_COOLDOWN)
}

fn fallback() -> Vec<Value> {
    PROVIDERS.iter().map(|provider| client(provider, None, None, None)).collect()
}

fn client(
    provider: &str,
    version: Option<String>,
    installed: Option<bool>,
    auth: Option<&'static str>,
) -> Value {
    let installed = installed.unwrap_or(version.is_some());
    json!({
        "provider": provider,
        "installed": installed,
        "version": version,
        "auth": auth.unwrap_or("Unknown"),
        "quotas": [],
    })
}

fn detect(dirs: &[PathBuf], home: Option<&Path>, probe_auth: bool) -> Vec<Value> {
    PROVIDERS
        .iter()
        .map(|provider| match find_tool(provider, dirs, home) {
            Some(path) => {
                let version = probe_version(&path, dirs);
                let auth = if probe_auth {
                    Some(probe_auth_status(provider, &path, dirs))
                } else {
                    None
                };
                client(provider, version, Some(true), auth)
            }
            None => client(provider, None, Some(false), None),
        })
        .collect()
}

fn current_dir() -> Option<PathBuf> {
    std::env::current_dir().ok()
}

fn home_dir() -> Option<PathBuf> {
    for key in ["HOME", "USERPROFILE"] {
        if let Some(value) = std::env::var_os(key) {
            if !value.is_empty() {
                return Some(PathBuf::from(value));
            }
        }
    }
    None
}

fn canonical(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

/// Absolute PATH entries only; never relative paths, the current directory or
/// anything inside it (project-local tools), and never a directory that does
/// not exist.
fn trusted_paths(env_path: Option<OsString>, cwd: Option<&Path>, home: Option<&Path>) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    let cwd = cwd.map(canonical);
    let mut push = |candidate: PathBuf| {
        if !candidate.is_absolute() {
            return;
        }
        let resolved = match fs::canonicalize(&candidate) {
            Ok(path) if path.is_dir() => path,
            _ => return,
        };
        if let Some(cwd) = cwd.as_deref() {
            if resolved.starts_with(cwd) {
                return;
            }
        }
        if !dirs.iter().any(|existing| existing == &resolved) {
            dirs.push(resolved);
        }
    };
    if let Some(env_path) = env_path {
        for entry in std::env::split_paths(&env_path) {
            push(entry);
        }
    }
    if let Some(home) = home {
        push(home.join(".local").join("bin"));
    }
    dirs
}

fn candidate_names(name: &str) -> Vec<String> {
    #[cfg(windows)]
    {
        vec![format!("{name}.exe"), name.to_string()]
    }
    #[cfg(not(windows))]
    {
        vec![name.to_string()]
    }
}

fn find_tool(name: &str, dirs: &[PathBuf], home: Option<&Path>) -> Option<PathBuf> {
    for dir in dirs {
        for file_name in candidate_names(name) {
            let candidate = dir.join(&file_name);
            if !is_executable_file(&candidate) {
                continue;
            }
            // Symlinks are allowed only when their target is a known trusted
            // installation location (the directory itself or a package/version dir).
            let Some(resolved) = fs::canonicalize(&candidate).ok() else {
                continue;
            };
            if !is_executable_file(&resolved) {
                continue;
            }
            if symlink_target_trusted(dir, &resolved, home) {
                return Some(resolved);
            }
        }
    }
    None
}

fn symlink_target_trusted(dir: &Path, resolved: &Path, home: Option<&Path>) -> bool {
    let dir = canonical(dir);
    if resolved.starts_with(&dir) {
        return true;
    }
    // ~/.local/bin/claude -> ~/.local/share/claude/versions/<version>
    if let Some(home) = home {
        let home = canonical(home);
        if dir == home.join(".local").join("bin")
            && resolved.starts_with(canonical(&home.join(".local").join("share").join("claude")))
        {
            return true;
        }
    }
    // <...>/node_modules/.bin/claude -> <...>/node_modules/<pkg>/...
    if dir.ends_with(Path::new("node_modules").join(".bin")) {
        if let Some(parent) = dir.parent() {
            if resolved.starts_with(parent) {
                return true;
            }
        }
    }
    // <prefix>/bin/claude -> <prefix>/lib/node_modules/<pkg>/...
    if dir.file_name() == Some(OsStr::new("bin")) {
        if let Some(prefix) = dir.parent() {
            if resolved.starts_with(canonical(&prefix.join("lib").join("node_modules"))) {
                return true;
            }
        }
    }
    false
}

fn is_executable_file(path: &Path) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() {
        return false;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        meta.permissions().mode() & 0o111 != 0
    }
    #[cfg(not(unix))]
    {
        true
    }
}

/// Direct spawn (no shell), cleared environment (no PATH injection), safe
/// working directory and a bounded, drained pipe that never blocks the caller.
fn cli_command(path: &Path, dirs: &[PathBuf]) -> Option<Command> {
    let path_env = std::env::join_paths(dirs).ok()?;
    let mut cmd = Command::new(path);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env_clear()
        .env("PATH", path_env);
    for key in ["HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA"] {
        if let Some(value) = std::env::var_os(key) {
            if !value.is_empty() {
                cmd.env(key, value);
            }
        }
    }
    if let Some(parent) = path.parent() {
        cmd.current_dir(parent);
    }
    Some(cmd)
}

fn run_bounded(
    path: &Path,
    dirs: &[PathBuf],
    args: &[&str],
    timeout: Duration,
    max_bytes: usize,
) -> Option<String> {
    let mut cmd = cli_command(path, dirs)?;
    cmd.args(args);
    let mut child = cmd.spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    let (sender, receiver) = mpsc::channel();
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 512];
        loop {
            match stdout.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(read) => {
                    if buf.len() < max_bytes {
                        let take = (max_bytes - buf.len()).min(read);
                        buf.extend_from_slice(&chunk[..take]);
                    }
                    // Keep draining so the child can never block on a full pipe.
                }
            }
        }
        let _ = sender.send(buf);
    });
    let deadline = Instant::now() + timeout;
    let mut finished = false;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => {
                finished = true;
                break;
            }
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            _ => break,
        }
    }
    if !finished {
        let _ = child.kill();
        let _ = child.wait();
    }
    let bytes = receiver.recv_timeout(Duration::from_millis(200)).ok()?;
    if !finished {
        return None;
    }
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

fn probe_version(path: &Path, dirs: &[PathBuf]) -> Option<String> {
    let text = run_bounded(path, dirs, &["--version"], VERSION_TIMEOUT, MAX_VERSION_BYTES)?;
    parse_version(&text)
}

fn probe_auth_status(provider: &str, path: &Path, dirs: &[PathBuf]) -> &'static str {
    match provider {
        "claude" => match run_bounded(
            path,
            dirs,
            &["auth", "status", "--json"],
            AUTH_TIMEOUT,
            MAX_AUTH_BYTES,
        ) {
            Some(text) => parse_claude_auth(&text),
            None => "Unknown",
        },
        "codex" => match run_bounded(
            path,
            dirs,
            &["login", "status"],
            AUTH_TIMEOUT,
            MAX_AUTH_BYTES,
        ) {
            Some(text) => parse_codex_auth(&text),
            None => "Unknown",
        },
        _ => "Unknown",
    }
}

/// Only the `loggedIn` boolean from `claude auth status --json`; any other
/// output, field or shape stays Unknown and is never surfaced.
fn parse_claude_auth(text: &str) -> &'static str {
    for line in text.lines().rev() {
        let line = line.trim();
        if !line.starts_with('{') {
            continue;
        }
        if let Ok(value) = serde_json::from_str::<Value>(line) {
            if let Some(logged_in) = value.get("loggedIn").and_then(Value::as_bool) {
                return if logged_in { "Authenticated" } else { "NotAuthenticated" };
            }
        }
    }
    "Unknown"
}

/// Recognize only the exact known `codex login status` positive and negative
/// lines; raw output is never returned or logged.
fn parse_codex_auth(text: &str) -> &'static str {
    let line = text.lines().map(str::trim).find(|line| !line.is_empty()).unwrap_or("");
    let lower = line.to_ascii_lowercase();
    if lower == "not logged in" {
        "NotAuthenticated"
    } else if lower == "logged in" || lower.starts_with("logged in using ") {
        "Authenticated"
    } else {
        "Unknown"
    }
}

/// User-visible version is numeric only (`2.1.3`, `0.5.0`); anything else is dropped.
fn parse_version(text: &str) -> Option<String> {
    for line in text.lines() {
        let line = line.trim();
        let bytes = line.as_bytes();
        let mut index = 0;
        while index < bytes.len() {
            if !bytes[index].is_ascii_digit() {
                index += 1;
                continue;
            }
            let start = index;
            let mut dots = 0;
            while index < bytes.len() && (bytes[index].is_ascii_digit() || bytes[index] == b'.') {
                if bytes[index] == b'.' {
                    dots += 1;
                }
                index += 1;
            }
            let token = line[start..index].trim_end_matches('.');
            if dots > 0 && !token.is_empty() && token.len() <= MAX_VERSION_CHARS {
                return Some(token.to_string());
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT: AtomicU64 = AtomicU64::new(0);

    fn temp_dir(tag: &str) -> PathBuf {
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "terax-usage-inventory-{}-{tag}-{id}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_script(path: &Path, body: &str) {
        fs::write(path, format!("#!/bin/sh\n{body}\n")).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
        }
    }

    #[test]
    fn trusted_paths_drop_relative_cwd_and_project_local_tools() {
        let dir = temp_dir("paths");
        let cwd = dir.join("project");
        let home = dir.join("home");
        fs::create_dir_all(cwd.join("node_modules").join(".bin")).unwrap();
        fs::create_dir_all(home.join(".local").join("bin")).unwrap();
        let env = std::env::join_paths([
            PathBuf::from("relative/bin"),
            PathBuf::from("."),
            cwd.clone(),
            cwd.join("node_modules").join(".bin"),
            home.join(".local").join("bin"),
        ])
        .unwrap();

        let dirs = trusted_paths(Some(env), Some(&cwd), Some(&home));
        let canonical_cwd = canonical(&cwd);
        assert!(!dirs.iter().any(|d| !d.is_absolute()));
        assert!(!dirs.iter().any(|d| d.starts_with(&canonical_cwd)));
        assert!(dirs.contains(&canonical(&home.join(".local").join("bin"))));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn find_tool_resolves_trusted_executable_only() {
        let dir = temp_dir("find");
        let bin = dir.join("bin");
        fs::create_dir_all(&bin).unwrap();
        let tool = bin.join("claude");
        write_script(&tool, "echo 1.0.0");
        let dirs = vec![canonical(&bin)];
        let found = find_tool("claude", &dirs, None);
        assert_eq!(found.unwrap(), canonical(&tool));
        assert!(find_tool("codex", &dirs, None).is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn untrusted_symlink_is_ignored() {
        let dir = temp_dir("symlink");
        let bin = dir.join("bin");
        let outside = dir.join("outside");
        fs::create_dir_all(&bin).unwrap();
        fs::create_dir_all(&outside).unwrap();
        let real = outside.join("codex");
        write_script(&real, "echo 1.0.0");
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&real, bin.join("codex")).unwrap();
            assert!(find_tool("codex", &[canonical(&bin)], None).is_none());
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn claude_and_npm_symlinks_inside_trusted_installations_resolve() {
        let dir = temp_dir("trusted-links");
        let home = dir.join("home");
        let local_bin = home.join(".local").join("bin");
        let versions = home.join(".local").join("share").join("claude").join("versions");
        fs::create_dir_all(&local_bin).unwrap();
        fs::create_dir_all(&versions).unwrap();
        let binary = versions.join("2.1.3");
        write_script(&binary, "echo '2.1.3 (Claude Code)'");
        std::os::unix::fs::symlink(&binary, local_bin.join("claude")).unwrap();
        let dirs = vec![canonical(&local_bin)];
        let found = find_tool("claude", &dirs, Some(&home)).unwrap();
        assert_eq!(found, canonical(&binary));

        // npm global bin: <prefix>/bin/claude -> <prefix>/lib/node_modules/@anthropic-ai/claude-code/cli.js
        let prefix = dir.join("prefix");
        let prefix_bin = prefix.join("bin");
        let pkg = prefix.join("lib").join("node_modules").join("@anthropic-ai").join("claude-code");
        fs::create_dir_all(&prefix_bin).unwrap();
        fs::create_dir_all(&pkg).unwrap();
        let cli = pkg.join("cli.js");
        write_script(&cli, "echo 2.1.4");
        std::os::unix::fs::symlink(&cli, prefix_bin.join("claude")).unwrap();
        assert_eq!(find_tool("claude", &[canonical(&prefix_bin)], None).unwrap(), canonical(&cli));

        // project node_modules/.bin: <root>/node_modules/.bin/claude -> <root>/node_modules/<pkg>/cli.js
        let npm_bin = dir.join("node_modules").join(".bin");
        let npm_pkg = dir.join("node_modules").join("claude-code");
        fs::create_dir_all(&npm_bin).unwrap();
        fs::create_dir_all(&npm_pkg).unwrap();
        let npm_cli = npm_pkg.join("cli.js");
        write_script(&npm_cli, "echo 2.1.5");
        std::os::unix::fs::symlink(&npm_cli, npm_bin.join("claude")).unwrap();
        assert_eq!(find_tool("claude", &[canonical(&npm_bin)], None).unwrap(), canonical(&npm_cli));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn version_parsing_numeric_only_and_bounded() {
        assert_eq!(parse_version("2.1.3 (Claude Code)\n"), Some("2.1.3".to_string()));
        assert_eq!(parse_version("\n  codex-cli 0.5.0  \nmore"), Some("0.5.0".to_string()));
        assert_eq!(parse_version("1.0.0-beta.1"), Some("1.0.0".to_string()));
        assert_eq!(parse_version("   \n"), None);
        assert_eq!(parse_version("no digits here"), None);
        assert_eq!(parse_version("1.0\u{0000}\u{0007}"), Some("1.0".to_string()));
        let long = format!("1.{}", "2".repeat(500));
        assert!(parse_version(&long).is_none());
    }

    #[test]
    fn auth_parsers_only_recognize_known_shapes() {
        assert_eq!(parse_claude_auth("{\"loggedIn\":true,\"email\":\"a@b\"}"), "Authenticated");
        assert_eq!(parse_claude_auth("{\"loggedIn\":false}"), "NotAuthenticated");
        assert_eq!(parse_claude_auth("{\"email\":\"a@b\"}"), "Unknown");
        assert_eq!(parse_claude_auth("not json"), "Unknown");
        assert_eq!(parse_codex_auth("Logged in using ChatGPT\n"), "Authenticated");
        assert_eq!(parse_codex_auth("Logged in using an API key - sk-secret\n"), "Authenticated");
        assert_eq!(parse_codex_auth("Not logged in\n"), "NotAuthenticated");
        assert_eq!(parse_codex_auth("Logged out\n"), "Unknown");
        assert_eq!(parse_codex_auth(""), "Unknown");
    }

    #[cfg(unix)]
    #[test]
    fn probes_fake_cli_without_touching_real_accounts() {
        let dir = temp_dir("fake-cli");
        let bin = dir.join("bin");
        fs::create_dir_all(&bin).unwrap();
        let claude = bin.join("claude");
        write_script(
            &claude,
            "if [ \"$1\" = \"auth\" ]; then echo '{\"loggedIn\":true}'; else echo '2.1.3 (Claude Code)'; fi",
        );
        let codex = bin.join("codex");
        write_script(
            &codex,
            "if [ \"$1\" = \"login\" ]; then echo 'Not logged in'; else echo 'codex-cli 0.5.0'; fi",
        );
        let dirs = vec![canonical(&bin)];
        let claude_path = find_tool("claude", &dirs, None).unwrap();
        assert_eq!(probe_version(&claude_path, &dirs), Some("2.1.3".to_string()));
        assert_eq!(probe_auth_status("claude", &claude_path, &dirs), "Authenticated");
        let codex_path = find_tool("codex", &dirs, None).unwrap();
        assert_eq!(probe_version(&codex_path, &dirs), Some("0.5.0".to_string()));
        assert_eq!(probe_auth_status("codex", &codex_path, &dirs), "NotAuthenticated");

        let noisy = bin.join("noisy");
        write_script(
            &noisy,
            "i=0; while [ $i -lt 2000 ]; do echo 'line of bogus output'; i=$((i+1)); done; echo '9.9.9'",
        );
        let noisy_dirs = vec![canonical(&bin)];
        // Output past the byte cap is truncated and yields no version.
        assert_eq!(probe_version(&noisy, &noisy_dirs), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn slow_cli_times_out_with_unknown() {
        let dir = temp_dir("timeout");
        let bin = dir.join("bin");
        fs::create_dir_all(&bin).unwrap();
        let claude = bin.join("claude");
        // PATH is cleared for probes, so exec an absolute binary.
        write_script(&claude, "exec /bin/sleep 30");
        let dirs = vec![canonical(&bin)];
        let started = Instant::now();
        let auth = probe_auth_status("claude", &claude, &dirs);
        assert_eq!(auth, "Unknown");
        assert!(started.elapsed() < AUTH_TIMEOUT + Duration::from_secs(2));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn cache_cooldown_limits_explicit_refreshes() {
        let slot: Mutex<Option<Cached>> = Mutex::new(None);
        let calls = AtomicU64::new(0);
        let compute = || {
            calls.fetch_add(1, Ordering::Relaxed);
            vec![client("claude", None, Some(false), None)]
        };
        let t0 = Instant::now();
        assert!(cached_refresh(&slot, false, t0, compute).is_some());
        assert!(cached_refresh(&slot, true, t0 + Duration::from_secs(1), compute).is_some());
        assert_eq!(calls.load(Ordering::Relaxed), 1);
        assert!(cached_refresh(&slot, true, t0 + REFRESH_COOLDOWN + Duration::from_secs(1), compute).is_some());
        assert_eq!(calls.load(Ordering::Relaxed), 2);
    }

    #[test]
    fn client_shape_auth_unknown_by_default() {
        let c = client("claude", Some("1.0".to_string()), Some(true), None);
        assert_eq!(c["provider"], json!("claude"));
        assert_eq!(c["installed"], json!(true));
        assert_eq!(c["version"], json!("1.0"));
        assert_eq!(c["auth"], json!("Unknown"));
        assert_eq!(c["quotas"], json!([]));
        let missing = client("codex", None, Some(false), None);
        assert_eq!(missing["installed"], json!(false));
        assert_eq!(missing["version"], Value::Null);
        assert_eq!(fallback().len(), 2);
    }
}
