//! Shipping the host inside the app and running it outside the install
//! (Phase 4, Task 4.5).
//!
//! Nothing runs from the install location: an AppImage is a mount that goes
//! away with the app, and a Windows `.exe` in use is locked, so an update
//! could not replace it. Before starting a host the app copies the agent it
//! already carries to `<data dir>/host/<version>/`:
//!
//! - the copy is atomic: temp file in the same directory, write, `fsync`,
//!   `chmod 0755`, `rename` over the destination;
//! - a copy whose sha256 already matches the source is reused, not rewritten;
//! - a corrupt copy is replaced by that same rename, never deleted first, so
//!   a failed write leaves the old file working;
//! - every copy a host was started from is recorded in `started` (JSON), and
//!   prune removes a version directory only when no recorded host is alive.
//!
//! Linux source: the static musl agent the installers already carry
//! (`agents/terax-agent-<arch>-linux-musl`), so the installer gains no file.
//! macOS and Windows: a native `terax-agent` in the bundle resources --
//! written, not built, not run on this machine.

use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::modules::remote_agent;

/// Under the data directory.
const HOST_DIR: &str = "host";
/// The JSON next to a copy: which host runs from it.
const STARTED: &str = "started";

/// What prune and Settings read: which host runs, from which version.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartedHost {
    pub pid: Option<u32>,
    /// The transient unit, when systemd started it (`start`'s `Launched`).
    pub unit: Option<String>,
    pub socket: String,
    pub started_ms: u64,
    /// The hash of the source the copy was made from.
    pub source_sha256: String,
}

/// A copy ready to run.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Copy {
    pub path: PathBuf,
    pub sha256: String,
    /// False when a matching copy was already there.
    pub copied: bool,
}

/// `<data dir>/host/<version>/`.
pub fn version_dir(data_dir: &Path, version: &str) -> PathBuf {
    data_dir.join(HOST_DIR).join(version)
}

/// The host binary's file name on this platform.
pub fn binary_name() -> &'static str {
    if cfg!(windows) {
        "terax-agent.exe"
    } else {
        "terax-agent"
    }
}

/// The agent the app carries for this machine: the static musl agent on
/// Linux (no new installer file), the bundled native agent elsewhere.
pub fn source(resource_dir: Option<&Path>, dev_root: Option<&Path>) -> Option<PathBuf> {
    #[cfg(target_os = "linux")]
    {
        let platform = format!("{}-linux-musl", std::env::consts::ARCH);
        remote_agent::find(&platform, resource_dir, dev_root)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = dev_root;
        resource_dir
            .map(|dir| dir.join(binary_name()))
            .filter(|path| path.is_file())
    }
}

fn sha256(path: &Path) -> io::Result<(u64, String)> {
    remote_agent::sha256_file(path)
}

/// Copies `source` to `<data dir>/host/<version>/terax-agent` unless a copy
/// with the same hash is already there.
pub fn ensure(data_dir: &Path, version: &str, source: &Path) -> io::Result<Copy> {
    let (_, wanted) = sha256(source)?;
    let dir = version_dir(data_dir, version);
    fs::create_dir_all(&dir)?;
    let destination = dir.join(binary_name());
    if destination.is_file() {
        if let Ok((_, current)) = sha256(&destination) {
            if current == wanted {
                return Ok(Copy { path: destination, sha256: wanted, copied: false });
            }
        }
        // A corrupt or older copy: the rename below replaces it. Never
        // delete it first: a failed write would leave nothing to run.
    }
    let temp = dir.join(format!(".{}.tmp-{}", binary_name(), std::process::id()));
    let result = (|| -> io::Result<()> {
        let mut input = fs::File::open(source)?;
        let mut output = fs::File::create(&temp)?;
        let mut buffer = vec![0u8; 64 * 1024];
        loop {
            let read = input.read(&mut buffer)?;
            if read == 0 {
                break;
            }
            output.write_all(&buffer[..read])?;
        }
        output.flush()?;
        output.sync_all()?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&temp, fs::Permissions::from_mode(0o755))?;
        }
        fs::rename(&temp, &destination)
    })();
    if let Err(error) = result {
        let _ = fs::remove_file(&temp);
        return Err(error);
    }
    Ok(Copy { path: destination, sha256: wanted, copied: true })
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Records the host this copy runs, beside it, 0600.
pub fn record_started(data_dir: &Path, version: &str, started: &StartedHost) -> io::Result<()> {
    let dir = version_dir(data_dir, version);
    fs::create_dir_all(&dir)?;
    let path = dir.join(STARTED);
    let temp = dir.join(format!(".{STARTED}.tmp-{}", std::process::id()));
    let json = serde_json::to_vec_pretty(started)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    fs::write(&temp, json)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&temp, fs::Permissions::from_mode(0o600))?;
    }
    fs::rename(&temp, &path)
}

/// A version's record, when it has one.
pub fn started(data_dir: &Path, version: &str) -> Option<StartedHost> {
    let path = version_dir(data_dir, version).join(STARTED);
    let bytes = fs::read(path).ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// Whether the host recorded for `version` is still alive. A pid is only
/// trusted when the record has one; a unit without a pid is checked by the
/// caller (systemd knows better than a stale pid does).
pub fn running(data_dir: &Path, version: &str) -> bool {
    let Some(started) = started(data_dir, version) else { return false };
    if let Some(pid) = started.pid {
        if pid_alive(pid) {
            return true;
        }
    }
    // A systemd-started host has no pid here; its socket is the proof it
    // is alive, and a host that answers is never pruned.
    socket_alive(Path::new(&started.socket))
}

#[cfg(unix)]
fn socket_alive(socket: &Path) -> bool {
    std::os::unix::net::UnixStream::connect(socket).is_ok()
}

#[cfg(not(unix))]
fn socket_alive(_socket: &Path) -> bool {
    false
}

#[cfg(unix)]
fn pid_alive(pid: u32) -> bool {
    // SAFETY: signal 0 only asks the kernel whether the pid exists.
    unsafe { libc::kill(pid as libc::pid_t, 0) == 0 }
}

#[cfg(not(unix))]
fn pid_alive(_pid: u32) -> bool {
    false
}

/// Removes version directories no live host runs from. `keep` is the
/// version this app is using now, never pruned. Returns what was removed.
pub fn prune(data_dir: &Path, keep: &str) -> io::Result<Vec<PathBuf>> {
    let root = data_dir.join(HOST_DIR);
    let mut removed = Vec::new();
    let entries = match fs::read_dir(&root) {
        Ok(entries) => entries,
        Err(ref error) if error.kind() == io::ErrorKind::NotFound => return Ok(removed),
        Err(error) => return Err(error),
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Some(version) = path.file_name().and_then(|name| name.to_str()) else { continue };
        if version == keep {
            continue;
        }
        // A host that still runs from this copy keeps it: its `started`
        // names a live pid, or its lock is held by the host's own start.
        if running(data_dir, version) {
            continue;
        }
        if lock_held(&path) {
            continue;
        }
        match fs::remove_dir_all(&path) {
            Ok(()) => removed.push(path),
            Err(ref error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    Ok(removed)
}

/// Whether some process holds `host.lock` in `dir` (a host starting or
/// running from it). A non-blocking exclusive `flock` that fails with
/// `EWOULDBLOCK` means held; the lock is released immediately otherwise.
#[cfg(unix)]
fn lock_held(dir: &Path) -> bool {
    use std::os::unix::io::AsRawFd;
    let lock = dir.join("host.lock");
    let Ok(file) = fs::OpenOptions::new().read(true).write(true).open(&lock) else {
        return false;
    };
    // SAFETY: flock on a file we own; LOCK_NB never blocks.
    let rc = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) };
    if rc == 0 {
        // SAFETY: same fd, ours.
        unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_UN) };
        return false;
    }
    true
}

#[cfg(not(unix))]
fn lock_held(_dir: &Path) -> bool {
    false
}

/// The record for a host just started.
pub fn started_for(socket: &Path, sha256: &str, pid: Option<u32>, unit: Option<String>) -> StartedHost {
    StartedHost {
        pid,
        unit,
        socket: socket.to_string_lossy().into_owned(),
        started_ms: now_ms(),
        source_sha256: sha256.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn source(dir: &Path, bytes: &[u8]) -> PathBuf {
        let path = dir.join("carried-agent");
        fs::write(&path, bytes).unwrap();
        path
    }

    #[test]
    fn a_copy_is_made_once_and_reused_after_its_hash_matches() {
        let dir = tempfile::tempdir().unwrap();
        let src = source(dir.path(), b"agent bytes");
        let data = dir.path().join("data");
        let first = ensure(&data, "0.9.9", &src).unwrap();
        assert!(first.copied);
        assert_eq!(fs::read(&first.path).unwrap(), b"agent bytes");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&first.path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o755, "the copy is executable");
        }
        let second = ensure(&data, "0.9.9", &src).unwrap();
        assert!(!second.copied, "the same bytes are not copied again");
        assert_eq!(second.sha256, first.sha256);
    }

    #[test]
    fn a_corrupt_copy_is_replaced_by_the_rename() {
        let dir = tempfile::tempdir().unwrap();
        let src = source(dir.path(), b"good agent");
        let data = dir.path().join("data");
        let copy = ensure(&data, "0.9.9", &src).unwrap();
        fs::write(&copy.path, b"truncated").unwrap();
        let again = ensure(&data, "0.9.9", &src).unwrap();
        assert!(again.copied);
        assert_eq!(fs::read(&again.path).unwrap(), b"good agent");
        // No temp file is left behind.
        let leftovers: Vec<_> = fs::read_dir(again.path.parent().unwrap())
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().starts_with('.'))
            .collect();
        assert!(leftovers.is_empty(), "{leftovers:?}");
    }

    #[cfg(unix)]
    #[test]
    fn the_started_record_names_the_pid_the_socket_and_the_hash() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("data");
        let record = started_for(Path::new("/run/user/1000/terax/host.sock"), "abc", Some(std::process::id()), None);
        record_started(&data, "0.9.9", &record).unwrap();
        assert_eq!(started(&data, "0.9.9"), Some(record));
        assert!(running(&data, "0.9.9"), "this process is alive");
        let text = fs::read_to_string(version_dir(&data, "0.9.9").join(STARTED)).unwrap();
        assert!(text.contains("\"sourceSha256\": \"abc\""), "{text}");
    }

    #[cfg(unix)]
    #[test]
    fn a_live_socket_keeps_its_copy_even_without_a_pid() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("data");
        let socket = dir.path().join("host.sock");
        let _listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
        let record = started_for(&socket, "sha", None, Some("terax-host-abc".into()));
        record_started(&data, "0.9.8", &record).unwrap();
        assert!(running(&data, "0.9.8"));
        drop(_listener);
        assert!(!running(&data, "0.9.8"), "a dead socket is not a live host");
    }

    #[cfg(unix)]
    #[test]
    fn prune_keeps_the_version_in_use_and_versions_a_host_still_runs_from() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("data");
        for version in ["0.9.7", "0.9.8", "0.9.9"] {
            fs::create_dir_all(version_dir(&data, version)).unwrap();
        }
        // 0.9.8 is running: its record names this live process.
        let record = started_for(Path::new("/tmp/x/host.sock"), "old", Some(std::process::id()), None);
        record_started(&data, "0.9.8", &record).unwrap();
        // 0.9.7's record names a pid that cannot exist.
        let dead = started_for(Path::new("/tmp/y/host.sock"), "older", Some(0x3fff_ffff), None);
        record_started(&data, "0.9.7", &dead).unwrap();
        let removed = prune(&data, "0.9.9").unwrap();
        assert_eq!(removed, [version_dir(&data, "0.9.7")]);
        assert!(version_dir(&data, "0.9.8").exists(), "a running host keeps its copy");
        assert!(version_dir(&data, "0.9.9").exists(), "the version in use is never pruned");
    }
}
