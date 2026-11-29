//! Upload sessions for the web app: staging folders, chunks, finish, abort.
//!
//! A browser never writes into the destination. Each upload lands in a
//! host-side staging folder, `<app cache>/web-uploads/<uploadId>/`, and
//! `finish` hands every top-level entry to `Workspace::import` once. A folder
//! therefore appears all at once, a name clash becomes "name copy", and an SSH
//! workspace works unchanged (the copy is the backend's own, over SSH).

use std::collections::{BTreeSet, HashMap, HashSet};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::modules::fs::index::FileIndexState;
use crate::modules::fs::mutate::{note_changed_in, resolve_authorized_root};
use crate::modules::fs::upload_path::{checked_relative, staging_join};
use crate::modules::workspace::{backend_for, WorkspaceEnv, WorkspaceRegistry};

pub const MAX_UPLOAD_TOTAL_BYTES: u64 = 10 * 1024 * 1024 * 1024;
pub const MAX_UPLOAD_FILES: usize = 50_000;
pub const UPLOAD_CHUNK_BYTES: usize = 8 * 1024 * 1024;
pub const UPLOAD_IDLE_TIMEOUT: Duration = Duration::from_secs(30 * 60);
/// Staging must keep this much room free beyond the upload itself.
pub const STAGING_FREE_MARGIN: u64 = 64 * 1024 * 1024;

/// What the host needs from the app around an upload: the authorized-root
/// check and the explorer's change notification. A trait object, so the HTTP
/// layer and its tests never hold a Tauri app handle.
pub trait TransferHost: Send + Sync {
    fn resolve_root(&self, workspace: &WorkspaceEnv, dest_dir: &str) -> Result<String, String>;
    fn note_changed(&self, workspace: &WorkspaceEnv, path: &str);
}

pub struct AppTransferHost(pub tauri::AppHandle);

impl TransferHost for AppTransferHost {
    fn resolve_root(&self, workspace: &WorkspaceEnv, dest_dir: &str) -> Result<String, String> {
        use tauri::Manager;
        let ws = backend_for(workspace);
        let registry = self.0.state::<WorkspaceRegistry>();
        resolve_authorized_root(&*ws, dest_dir, &registry)
    }

    fn note_changed(&self, workspace: &WorkspaceEnv, path: &str) {
        use tauri::Manager;
        let index = self.0.state::<FileIndexState>();
        note_changed_in(&index, workspace, path);
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Conflict {
    /// "name copy", "name copy 2"… (the default).
    Rename,
    /// Refuse a clash, so the browser can ask.
    Fail,
}

fn default_conflict() -> Conflict {
    Conflict::Rename
}

/// Who began an upload. Every later request must match the device, and a
/// session end drops its uploads.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Owner {
    pub device: String,
    pub session: String,
}

#[derive(Clone, Debug, Deserialize)]
pub struct BeginFile {
    pub path: String,
    pub size: u64,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BeginRequest {
    pub session: String,
    pub dest_dir: String,
    pub workspace: WorkspaceEnv,
    #[serde(default = "default_conflict")]
    pub conflict: Conflict,
    pub files: Vec<BeginFile>,
    #[serde(default)]
    pub dirs: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Begun {
    #[serde(rename = "uploadId")]
    pub upload_id: String,
    #[serde(rename = "chunkSize")]
    pub chunk_size: usize,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ImportedEntry {
    pub name: String,
    pub path: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum UploadError {
    BadRequest(String),
    Forbidden(String),
    NotFound,
    Conflict { received: u64 },
    TooLarge(String),
    NoSpace,
    Internal(String),
}

struct Staged {
    segments: Vec<String>,
    size: u64,
    received: u64,
}

struct Upload {
    device: String,
    session: String,
    dest_dir: String,
    workspace: WorkspaceEnv,
    conflict: Conflict,
    files: Vec<Staged>,
    dirs: Vec<Vec<String>>,
    staging_root: PathBuf,
    last_seen: Instant,
}

pub struct UploadState {
    /// `<app cache>/web-uploads`.
    base: PathBuf,
    host: Arc<dyn TransferHost>,
    uploads: Mutex<HashMap<String, Upload>>,
}

impl UploadState {
    pub fn new(base: PathBuf, host: Arc<dyn TransferHost>) -> Self {
        let _ = std::fs::create_dir_all(&base);
        Self {
            base,
            host,
            uploads: Mutex::new(HashMap::new()),
        }
    }

    /// Declares an upload: every path is checked, the limits and the staging
    /// free space are enforced, and the staging tree is created empty. Nothing
    /// is written outside it.
    pub fn begin(
        &self,
        request: BeginRequest,
        owner: Owner,
        now: Instant,
    ) -> Result<Begun, UploadError> {
        let windows_rules = cfg!(windows);
        let mut files = Vec::with_capacity(request.files.len());
        let mut file_paths: HashSet<String> = HashSet::new();
        let mut total: u64 = 0;
        for file in &request.files {
            let segments = checked_relative(&file.path, windows_rules)
                .map_err(UploadError::BadRequest)?;
            let joined = segments.join("/");
            if !file_paths.insert(joined) {
                return Err(UploadError::BadRequest(format!(
                    "duplicate upload path: {}",
                    file.path
                )));
            }
            total = total
                .checked_add(file.size)
                .ok_or_else(|| UploadError::TooLarge("upload is too large".into()))?;
            files.push(Staged {
                segments,
                size: file.size,
                received: 0,
            });
        }
        if files.len() > MAX_UPLOAD_FILES {
            return Err(UploadError::TooLarge(format!(
                "more than {MAX_UPLOAD_FILES} files"
            )));
        }
        if total > MAX_UPLOAD_TOTAL_BYTES {
            return Err(UploadError::TooLarge(format!(
                "more than {MAX_UPLOAD_TOTAL_BYTES} bytes"
            )));
        }

        let mut dirs = Vec::with_capacity(request.dirs.len());
        let mut dir_paths: HashSet<String> = HashSet::new();
        for dir in &request.dirs {
            let segments =
                checked_relative(dir, windows_rules).map_err(UploadError::BadRequest)?;
            let joined = segments.join("/");
            if dir_paths.insert(joined) {
                dirs.push(segments);
            }
        }
        if files.is_empty() && dirs.is_empty() {
            return Err(UploadError::BadRequest("nothing to upload".into()));
        }
        // A file may not also be a folder: its path cannot be a declared
        // folder, nor the parent of another entry.
        for dir in dir_paths.iter() {
            if file_paths.contains(dir) {
                return Err(UploadError::BadRequest(format!(
                    "path is both a file and a folder: {dir}"
                )));
            }
        }
        for file in file_paths.iter() {
            let segments: Vec<&str> = file.split('/').collect();
            for end in 1..segments.len() {
                let prefix = segments[..end].join("/");
                if file_paths.contains(&prefix) {
                    return Err(UploadError::BadRequest(format!(
                        "path is both a file and a folder: {prefix}"
                    )));
                }
            }
        }

        let dest_dir = self
            .host
            .resolve_root(&request.workspace, &request.dest_dir)
            .map_err(UploadError::Forbidden)?;

        let free = free_space(&self.base).unwrap_or(0);
        if free < total.saturating_add(STAGING_FREE_MARGIN) {
            return Err(UploadError::NoSpace);
        }

        let upload_id = random_id();
        let staging_root = self.base.join(&upload_id);
        let built = (|| -> std::io::Result<()> {
            std::fs::create_dir_all(&staging_root)?;
            for dir in &dirs {
                std::fs::create_dir_all(staging_join(&staging_root, dir))?;
            }
            for file in &files {
                let path = staging_join(&staging_root, &file.segments);
                if let Some(parent) = path.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                std::fs::File::create(&path)?;
            }
            Ok(())
        })();
        if let Err(error) = built {
            let _ = std::fs::remove_dir_all(&staging_root);
            return Err(UploadError::Internal(error.to_string()));
        }

        self.uploads.lock().unwrap().insert(
            upload_id.clone(),
            Upload {
                device: owner.device,
                session: owner.session,
                dest_dir,
                workspace: request.workspace,
                conflict: request.conflict,
                files,
                dirs,
                staging_root,
                last_seen: now,
            },
        );
        Ok(Begun {
            upload_id,
            chunk_size: UPLOAD_CHUNK_BYTES,
        })
    }

    /// Appends one chunk at the offset the host is waiting for. Any other
    /// offset is a conflict carrying the acknowledged size, so a retry or a
    /// duplicate resumes instead of corrupting the file.
    pub fn write_chunk(
        &self,
        upload_id: &str,
        device: &str,
        file_index: usize,
        offset: u64,
        bytes: &[u8],
        now: Instant,
    ) -> Result<u64, UploadError> {
        let mut guard = self.uploads.lock().unwrap();
        let upload = guard
            .get_mut(upload_id)
            .filter(|upload| upload.device == device)
            .ok_or(UploadError::NotFound)?;
        let file = upload
            .files
            .get_mut(file_index)
            .ok_or_else(|| UploadError::BadRequest("no such file in this upload".into()))?;
        if offset != file.received {
            return Err(UploadError::Conflict {
                received: file.received,
            });
        }
        let end = offset
            .checked_add(bytes.len() as u64)
            .ok_or_else(|| UploadError::TooLarge("chunk is too large".into()))?;
        if end > file.size {
            return Err(UploadError::TooLarge(
                "chunk runs past the declared file size".into(),
            ));
        }
        let path = staging_join(&upload.staging_root, &file.segments);
        let write = std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .and_then(|mut target| {
                target.write_all(bytes)?;
                if end == file.size {
                    target.sync_all()?;
                }
                Ok(())
            });
        if let Err(error) = write {
            return Err(UploadError::Internal(error.to_string()));
        }
        file.received = end;
        upload.last_seen = now;
        Ok(end)
    }

    /// Imports every top-level staged entry into the destination, then removes
    /// the staging folder. Every file must be complete first.
    pub fn finish(
        &self,
        upload_id: &str,
        device: &str,
    ) -> Result<Vec<ImportedEntry>, UploadError> {
        let upload = {
            let mut guard = self.uploads.lock().unwrap();
            match guard.get(upload_id) {
                Some(upload) if upload.device == device => guard.remove(upload_id).unwrap(),
                _ => return Err(UploadError::NotFound),
            }
        };
        let incomplete: Vec<String> = upload
            .files
            .iter()
            .filter(|file| file.received != file.size)
            .map(|file| file.segments.join("/"))
            .collect();
        if !incomplete.is_empty() {
            self.uploads
                .lock()
                .unwrap()
                .insert(upload_id.to_string(), upload);
            return Err(UploadError::BadRequest(format!(
                "upload is incomplete: {}",
                incomplete.join(", ")
            )));
        }

        let dest_dir = match self
            .host
            .resolve_root(&upload.workspace, &upload.dest_dir)
        {
            Ok(dest) => dest,
            Err(error) => {
                let _ = std::fs::remove_dir_all(&upload.staging_root);
                return Err(UploadError::Forbidden(error));
            }
        };
        let mut tops: BTreeSet<String> = BTreeSet::new();
        for file in &upload.files {
            if let Some(first) = file.segments.first() {
                tops.insert(first.clone());
            }
        }
        for dir in &upload.dirs {
            if let Some(first) = dir.first() {
                tops.insert(first.clone());
            }
        }

        let ws = backend_for(&upload.workspace);
        let rename = upload.conflict == Conflict::Rename;
        let mut entries = Vec::with_capacity(tops.len());
        for top in tops {
            let source = upload.staging_root.join(&top);
            match ws.import(&source, &dest_dir, rename) {
                Ok(name) => {
                    let path = join_workspace_path(&dest_dir, &name);
                    self.host.note_changed(&upload.workspace, &path);
                    entries.push(ImportedEntry { name, path });
                }
                Err(error) => {
                    let _ = std::fs::remove_dir_all(&upload.staging_root);
                    return Err(UploadError::Internal(error.to_string()));
                }
            }
        }
        let _ = std::fs::remove_dir_all(&upload.staging_root);
        Ok(entries)
    }

    /// Removes an upload and its staging folder.
    pub fn abort(&self, upload_id: &str, device: &str) -> Result<(), UploadError> {
        let upload = {
            let mut guard = self.uploads.lock().unwrap();
            match guard.get(upload_id) {
                Some(upload) if upload.device == device => guard.remove(upload_id).unwrap(),
                _ => return Err(UploadError::NotFound),
            }
        };
        let _ = std::fs::remove_dir_all(&upload.staging_root);
        Ok(())
    }

    /// Removes every upload of a device, e.g. when its `app` grant is revoked.
    pub fn abort_device(&self, device: &str) {
        let removed: Vec<Upload> = {
            let mut guard = self.uploads.lock().unwrap();
            let ids: Vec<String> = guard
                .iter()
                .filter(|(_, upload)| upload.device == device)
                .map(|(id, _)| id.clone())
                .collect();
            ids.into_iter()
                .filter_map(|id| guard.remove(&id))
                .collect()
        };
        for upload in removed {
            let _ = std::fs::remove_dir_all(&upload.staging_root);
        }
    }

    /// Drops uploads idle past the timeout (and any session `keep` refuses).
    pub fn sweep(&self, now: Instant, keep_session: &(dyn Fn(&str) -> bool + Sync)) {
        let removed: Vec<Upload> = {
            let mut guard = self.uploads.lock().unwrap();
            let ids: Vec<String> = guard
                .iter()
                .filter(|(_, upload)| {
                    now.saturating_duration_since(upload.last_seen) >= UPLOAD_IDLE_TIMEOUT
                        || !keep_session(&upload.session)
                })
                .map(|(id, _)| id.clone())
                .collect();
            ids.into_iter()
                .filter_map(|id| guard.remove(&id))
                .collect()
        };
        for upload in removed {
            let _ = std::fs::remove_dir_all(&upload.staging_root);
        }
    }

    /// Every upload and every leftover staging folder, on listener start and
    /// stop (a previous run may have left folders behind).
    pub fn clear_all(&self) {
        let removed: Vec<Upload> = {
            let mut guard = self.uploads.lock().unwrap();
            guard.drain().map(|(_, upload)| upload).collect()
        };
        for upload in removed {
            let _ = std::fs::remove_dir_all(&upload.staging_root);
        }
        if let Ok(dir) = std::fs::read_dir(&self.base) {
            for entry in dir.flatten() {
                let _ = std::fs::remove_dir_all(entry.path());
            }
        }
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.uploads.lock().unwrap().len()
    }
}

fn join_workspace_path(dir: &str, name: &str) -> String {
    if dir.ends_with('/') {
        format!("{dir}{name}")
    } else {
        format!("{dir}/{name}")
    }
}

fn random_id() -> String {
    let mut bytes = [0u8; 16];
    if getrandom::fill(&mut bytes).is_err() {
        // No randomness means no safe ids; a timestamp is still unguessable
        // enough within one process, and the id is bound to its device.
        return format!("{:x}-{}", std::process::id(), unique_seq());
    }
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn unique_seq() -> u64 {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    SEQ.fetch_add(1, Ordering::Relaxed)
}

/// Free bytes on the disk holding `path`.
#[cfg(unix)]
fn free_space(path: &Path) -> std::io::Result<u64> {
    use std::os::unix::ffi::OsStrExt;
    let c_path = std::ffi::CString::new(path.as_os_str().as_bytes())
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidInput, "path has NUL"))?;
    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statvfs(c_path.as_ptr(), &mut stat) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok((stat.f_bavail as u64).saturating_mul(stat.f_frsize as u64))
}

#[cfg(windows)]
fn free_space(path: &Path) -> std::io::Result<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut free: u64 = 0;
    let ok = unsafe {
        GetDiskFreeSpaceExW(wide.as_ptr(), &mut free, std::ptr::null_mut(), std::ptr::null_mut())
    };
    if ok == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(free)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::modules::workspace::WorkspaceRegistry;
    use std::sync::Mutex;

    struct TestHost {
        registry: WorkspaceRegistry,
        notes: Mutex<Vec<String>>,
    }

    impl TestHost {
        fn new() -> Self {
            Self {
                registry: WorkspaceRegistry::default(),
                notes: Mutex::new(Vec::new()),
            }
        }

        fn authorize(&self, dir: &Path) {
            self.registry.authorize(dir).unwrap();
        }

        fn notes(&self) -> Vec<String> {
            self.notes.lock().unwrap().clone()
        }
    }

    impl TransferHost for TestHost {
        fn resolve_root(&self, workspace: &WorkspaceEnv, dest_dir: &str) -> Result<String, String> {
            let ws = backend_for(workspace);
            resolve_authorized_root(&*ws, dest_dir, &self.registry)
        }

        fn note_changed(&self, _workspace: &WorkspaceEnv, path: &str) {
            self.notes.lock().unwrap().push(path.to_string());
        }
    }

    struct Fixture {
        _staging: tempfile::TempDir,
        dest: tempfile::TempDir,
        host: Arc<TestHost>,
        state: UploadState,
    }

    fn fixture() -> Fixture {
        let staging = tempfile::tempdir().unwrap();
        let dest = tempfile::tempdir().unwrap();
        let host = Arc::new(TestHost::new());
        host.authorize(dest.path());
        let state = UploadState::new(staging.path().join("web-uploads"), host.clone());
        Fixture {
            _staging: staging,
            dest,
            host,
            state,
        }
    }

    fn path_string(path: &Path) -> String {
        path.to_string_lossy().into_owned()
    }

    fn owner() -> Owner {
        Owner {
            device: "dev-1".into(),
            session: "sess-1".into(),
        }
    }

    fn begin_request(dest: &Path, files: &[(&str, u64)], dirs: &[&str]) -> BeginRequest {
        BeginRequest {
            session: "sess-1".into(),
            dest_dir: path_string(dest),
            workspace: WorkspaceEnv::Local,
            conflict: Conflict::Rename,
            files: files
                .iter()
                .map(|(path, size)| BeginFile {
                    path: (*path).into(),
                    size: *size,
                })
                .collect(),
            dirs: dirs.iter().map(|dir| (*dir).to_string()).collect(),
        }
    }

    #[test]
    fn two_files_and_an_empty_folder_land_after_finish() {
        let fixture = fixture();
        let now = Instant::now();
        let begun = fixture
            .state
            .begin(
                begin_request(
                    fixture.dest.path(),
                    &[("a.txt", 3), ("nested/b.txt", 2)],
                    &["empty/deeper"],
                ),
                owner(),
                now,
            )
            .unwrap();
        assert_eq!(begun.chunk_size, UPLOAD_CHUNK_BYTES);

        let id = &begun.upload_id;
        fixture
            .state
            .write_chunk(id, "dev-1", 0, 0, b"abc", now)
            .unwrap();
        fixture
            .state
            .write_chunk(id, "dev-1", 1, 0, b"de", now)
            .unwrap();
        let entries = fixture.state.finish(id, "dev-1").unwrap();

        assert_eq!(
            std::fs::read(fixture.dest.path().join("a.txt")).unwrap(),
            b"abc"
        );
        assert_eq!(
            std::fs::read(fixture.dest.path().join("nested/b.txt")).unwrap(),
            b"de"
        );
        assert!(fixture.dest.path().join("empty/deeper").is_dir());
        assert_eq!(entries.len(), 3);
        assert_eq!(fixture.state.len(), 0);
        assert!(!stored_path_exists(&fixture, id));
        assert_eq!(fixture.host.notes().len(), 3);
    }

    fn stored_path_exists(fixture: &Fixture, id: &str) -> bool {
        // The staging folder is gone once finish removed it.
        fixture._staging.path().join("web-uploads").join(id).exists()
    }

    #[test]
    fn a_clash_keeps_both_and_leaves_the_original_alone() {
        let fixture = fixture();
        std::fs::write(fixture.dest.path().join("a.txt"), b"original").unwrap();
        let now = Instant::now();
        let begun = fixture
            .state
            .begin(
                begin_request(fixture.dest.path(), &[("a.txt", 3)], &[]),
                owner(),
                now,
            )
            .unwrap();
        fixture
            .state
            .write_chunk(&begun.upload_id, "dev-1", 0, 0, b"new", now)
            .unwrap();
        let entries = fixture.state.finish(&begun.upload_id, "dev-1").unwrap();

        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].name, "a copy.txt");
        assert_eq!(
            std::fs::read(fixture.dest.path().join("a.txt")).unwrap(),
            b"original"
        );
        assert_eq!(
            std::fs::read(fixture.dest.path().join("a copy.txt")).unwrap(),
            b"new"
        );
    }

    #[test]
    fn fail_never_replaces_an_existing_entry() {
        let fixture = fixture();
        std::fs::write(fixture.dest.path().join("a.txt"), b"original").unwrap();
        let now = Instant::now();
        let mut request = begin_request(fixture.dest.path(), &[("a.txt", 3)], &[]);
        request.conflict = Conflict::Fail;
        let begun = fixture.state.begin(request, owner(), now).unwrap();
        fixture
            .state
            .write_chunk(&begun.upload_id, "dev-1", 0, 0, b"new", now)
            .unwrap();
        assert!(fixture.state.finish(&begun.upload_id, "dev-1").is_err());
        assert_eq!(
            std::fs::read(fixture.dest.path().join("a.txt")).unwrap(),
            b"original"
        );
    }

    #[test]
    fn a_chunk_at_the_wrong_offset_reports_what_was_received() {
        let fixture = fixture();
        let now = Instant::now();
        let begun = fixture
            .state
            .begin(
                begin_request(fixture.dest.path(), &[("a.txt", 10)], &[]),
                owner(),
                now,
            )
            .unwrap();
        let id = &begun.upload_id;
        assert_eq!(
            fixture.state.write_chunk(id, "dev-1", 0, 0, b"abcde", now),
            Ok(5)
        );
        assert_eq!(
            fixture.state.write_chunk(id, "dev-1", 0, 0, b"abcde", now),
            Err(UploadError::Conflict { received: 5 })
        );
        // A duplicate of an acknowledged chunk leaves the file as it was.
        assert_eq!(
            fixture.state.write_chunk(id, "dev-1", 0, 7, b"xyz", now),
            Err(UploadError::Conflict { received: 5 })
        );
        // Resuming where the host is appends the rest.
        fixture
            .state
            .write_chunk(id, "dev-1", 0, 5, b"fghij", now)
            .unwrap();
    }

    #[test]
    fn a_chunk_past_the_declared_size_is_refused() {
        let fixture = fixture();
        let now = Instant::now();
        let begun = fixture
            .state
            .begin(
                begin_request(fixture.dest.path(), &[("a.txt", 4)], &[]),
                owner(),
                now,
            )
            .unwrap();
        assert!(matches!(
            fixture
                .state
                .write_chunk(&begun.upload_id, "dev-1", 0, 0, b"too long", now),
            Err(UploadError::TooLarge(_))
        ));
    }

    #[test]
    fn an_incomplete_finish_is_refused_and_keeps_the_upload() {
        let fixture = fixture();
        let now = Instant::now();
        let begun = fixture
            .state
            .begin(
                begin_request(fixture.dest.path(), &[("a.txt", 4)], &[]),
                owner(),
                now,
            )
            .unwrap();
        fixture
            .state
            .write_chunk(&begun.upload_id, "dev-1", 0, 0, b"ab", now)
            .unwrap();
        assert!(matches!(
            fixture.state.finish(&begun.upload_id, "dev-1"),
            Err(UploadError::BadRequest(_))
        ));
        assert_eq!(fixture.state.len(), 1);
        assert!(stored_path_exists(&fixture, &begun.upload_id));
        assert!(!fixture.dest.path().join("a.txt").exists());
    }

    #[test]
    fn abort_and_sweep_remove_the_staging_folder() {
        let fixture = fixture();
        let now = Instant::now();
        let first = fixture
            .state
            .begin(
                begin_request(fixture.dest.path(), &[("a.txt", 1)], &[]),
                owner(),
                now,
            )
            .unwrap();
        fixture.state.abort(&first.upload_id, "dev-1").unwrap();
        assert!(!stored_path_exists(&fixture, &first.upload_id));
        assert!(matches!(
            fixture.state.abort(&first.upload_id, "dev-1"),
            Err(UploadError::NotFound)
        ));

        let second = fixture
            .state
            .begin(
                begin_request(fixture.dest.path(), &[("b.txt", 1)], &[]),
                owner(),
                now,
            )
            .unwrap();
        fixture.state.sweep(now + UPLOAD_IDLE_TIMEOUT, &|_| true);
        assert!(!stored_path_exists(&fixture, &second.upload_id));
        assert_eq!(fixture.state.len(), 0);
    }

    #[test]
    fn sweeping_drops_uploads_whose_session_ended() {
        let fixture = fixture();
        let now = Instant::now();
        let begun = fixture
            .state
            .begin(
                begin_request(fixture.dest.path(), &[("a.txt", 1)], &[]),
                owner(),
                now,
            )
            .unwrap();
        fixture.state.sweep(now, &|session| session != "sess-1");
        assert_eq!(fixture.state.len(), 0);
        assert!(!stored_path_exists(&fixture, &begun.upload_id));
    }

    #[test]
    fn another_device_may_not_write_or_finish_an_upload() {
        let fixture = fixture();
        let now = Instant::now();
        let begun = fixture
            .state
            .begin(
                begin_request(fixture.dest.path(), &[("a.txt", 1)], &[]),
                owner(),
                now,
            )
            .unwrap();
        assert_eq!(
            fixture
                .state
                .write_chunk(&begun.upload_id, "dev-2", 0, 0, b"x", now),
            Err(UploadError::NotFound)
        );
        assert_eq!(
            fixture.state.finish(&begun.upload_id, "dev-2"),
            Err(UploadError::NotFound)
        );
        assert_eq!(
            fixture.state.abort(&begun.upload_id, "dev-2"),
            Err(UploadError::NotFound)
        );
        // The owner can still use it.
        fixture
            .state
            .write_chunk(&begun.upload_id, "dev-1", 0, 0, b"x", now)
            .unwrap();
    }

    #[test]
    fn the_file_and_byte_caps_are_refused_at_begin() {
        let fixture = fixture();
        let now = Instant::now();
        let too_many: Vec<BeginFile> = (0..=MAX_UPLOAD_FILES)
            .map(|index| BeginFile {
                path: format!("f{index}.txt"),
                size: 0,
            })
            .collect();
        let mut request = begin_request(fixture.dest.path(), &[], &[]);
        request.files = too_many;
        assert!(matches!(
            fixture.state.begin(request, owner(), now),
            Err(UploadError::TooLarge(_))
        ));

        let two_large = vec![
            BeginFile {
                path: "a.bin".into(),
                size: MAX_UPLOAD_TOTAL_BYTES / 2 + 1,
            },
            BeginFile {
                path: "b.bin".into(),
                size: MAX_UPLOAD_TOTAL_BYTES / 2 + 1,
            },
        ];
        let mut request = begin_request(fixture.dest.path(), &[], &[]);
        request.files = two_large;
        assert!(matches!(
            fixture.state.begin(request, owner(), now),
            Err(UploadError::TooLarge(_))
        ));
        assert_eq!(fixture.state.len(), 0);
    }

    #[test]
    fn bad_paths_are_refused_and_nothing_is_staged() {
        let fixture = fixture();
        for path in ["../escape.txt", "/etc/passwd", "a//b", "a/./b", ""] {
            let request = begin_request(fixture.dest.path(), &[(path, 1)], &[]);
            assert!(
                matches!(
                    fixture.state.begin(request, owner(), Instant::now()),
                    Err(UploadError::BadRequest(_))
                ),
                "{path:?} should be refused"
            );
        }
        let duplicate = begin_request(
            fixture.dest.path(),
            &[("a.txt", 1), ("a.txt", 1)],
            &[],
        );
        assert!(matches!(
            fixture.state.begin(duplicate, owner(), Instant::now()),
            Err(UploadError::BadRequest(_))
        ));
        let file_and_folder = begin_request(fixture.dest.path(), &[("a/b.txt", 1)], &["a/b.txt"]);
        assert!(matches!(
            fixture.state.begin(file_and_folder, owner(), Instant::now()),
            Err(UploadError::BadRequest(_))
        ));
    }

    #[test]
    fn an_unauthorized_destination_is_refused() {
        let fixture = fixture();
        let outside = tempfile::tempdir().unwrap();
        let request = begin_request(outside.path(), &[("a.txt", 1)], &[]);
        assert!(matches!(
            fixture.state.begin(request, owner(), Instant::now()),
            Err(UploadError::Forbidden(_))
        ));
        assert_eq!(fixture.state.len(), 0);
    }

    #[test]
    fn clear_all_removes_uploads_and_a_previous_runs_leftovers() {
        let fixture = fixture();
        let now = Instant::now();
        let begun = fixture
            .state
            .begin(
                begin_request(fixture.dest.path(), &[("a.txt", 1)], &[]),
                owner(),
                now,
            )
            .unwrap();
        let leftover = fixture._staging.path().join("web-uploads").join("old-run");
        std::fs::create_dir_all(leftover.join("nest")).unwrap();
        std::fs::write(leftover.join("nest/file.txt"), b"x").unwrap();

        fixture.state.clear_all();
        assert_eq!(fixture.state.len(), 0);
        assert!(!stored_path_exists(&fixture, &begun.upload_id));
        assert!(!leftover.exists());
    }
}
