//! Extract Here for a zip archive in the explorer. The archive is read
//! through the workspace, so a server's zip works too, unpacked into a
//! staging folder on this machine, and published beside the archive with
//! `Workspace::import`, which never replaces an existing entry.

use super::{
    index::FileIndexState,
    mutate::{note_dir_changed_in, resolve_authorized_root},
    read_policy::readable_in,
    to_canon,
};
use crate::modules::workspace::{
    backend_for, is_absolute_in, resolve_path, within, WorkspaceEnv, WorkspaceRegistry,
};
use std::io::{self, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use tauri::Manager;
use terax_workspace_core::workspace::{EntryKind, ReadRequest, Workspace};

const MAX_ENTRIES: usize = 100_000;
/// Stops a zip bomb: the bytes actually written, not what the headers claim.
const MAX_UNPACKED_BYTES: u64 = 16 << 30;

#[tauri::command]
pub async fn fs_extract_zip(
    app: tauri::AppHandle,
    archive: String,
    root: String,
    workspace: Option<WorkspaceEnv>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        extract_zip(
            &archive,
            &root,
            &WorkspaceEnv::from_option(workspace),
            &app.state::<WorkspaceRegistry>(),
            &app.state::<FileIndexState>(),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Unpacks `archive` into a new folder beside it and returns that folder's
/// path. An archive holding one top folder is unpacked as that folder.
pub(crate) fn extract_zip(
    archive: &str,
    root: &str,
    workspace: &WorkspaceEnv,
    registry: &WorkspaceRegistry,
    index: &FileIndexState,
) -> Result<String, String> {
    if !is_absolute_in(workspace, archive) {
        return Err("archive path must be absolute".into());
    }
    let ws = backend_for(workspace);
    let root = resolve_authorized_root(&*ws, root, registry)?;
    let archive = ws
        .canonicalize(archive)
        .map_err(|error| error.to_string())?;
    if !within(workspace, &archive, &root) {
        return Err("archive is outside the authorized workspace".into());
    }
    readable_in(&archive, workspace)?;
    let meta = ws.metadata(&archive).map_err(|error| error.to_string())?;
    if meta.kind != EntryKind::File {
        return Err("archive is not a file".into());
    }
    let archive_path = Path::new(&archive);
    let dest = archive_path
        .parent()
        .map(|parent| parent.to_string_lossy().into_owned())
        .ok_or("archive has no parent folder")?;
    let name = folder_name(archive_path);

    // A server's files are staged on this machine; a local folder stages in
    // place so a big archive is not written to a RAM-backed /tmp.
    let staging_parent = match workspace {
        WorkspaceEnv::Ssh { .. } => std::env::temp_dir(),
        _ => resolve_path(&dest, workspace),
    };
    let staging = tempfile::Builder::new()
        .prefix(".terax-extract-")
        .tempdir_in(&staging_parent)
        .map_err(|error| error.to_string())?;
    let unpacked = staging.path().join(&name);
    let reader = BufReader::with_capacity(
        256 << 10,
        WorkspaceFile {
            ws: &*ws,
            path: &archive,
            pos: 0,
            len: meta.len,
        },
    );
    unpack(reader, &unpacked).map_err(|error| format!("couldn't extract: {error}"))?;
    let source = single_folder(&unpacked).unwrap_or(unpacked);
    let created = ws
        .import(&source, &dest, true)
        .map_err(|error| error.to_string())?;
    note_dir_changed_in(index, workspace, &dest);
    Ok(to_canon(Path::new(&dest).join(created)))
}

/// `site.zip` unpacks into `site`.
fn folder_name(archive: &Path) -> String {
    let file = archive
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let stem = match file.len().checked_sub(4) {
        Some(at) if file.is_char_boundary(at) && file[at..].eq_ignore_ascii_case(".zip") => {
            &file[..at]
        }
        _ => file.as_str(),
    };
    if stem.is_empty() {
        "archive".into()
    } else {
        stem.into()
    }
}

/// The only entry of `dir`, when it is a folder.
fn single_folder(dir: &Path) -> Option<PathBuf> {
    let mut entries = std::fs::read_dir(dir).ok()?;
    let only = entries.next()?.ok()?;
    if entries.next().is_some() || !only.file_type().ok()?.is_dir() {
        return None;
    }
    Some(only.path())
}

fn invalid(message: String) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

/// Unpacks into the new folder `out`. Entry paths that would leave `out` are
/// refused; symbolic links are skipped, so nothing written can point outside.
fn unpack<R: Read + Seek>(reader: R, out: &Path) -> io::Result<()> {
    let mut zip = zip::ZipArchive::new(reader)?;
    if zip.len() > MAX_ENTRIES {
        return Err(invalid(format!("more than {MAX_ENTRIES} entries")));
    }
    std::fs::create_dir(out)?;
    let mut budget = MAX_UNPACKED_BYTES;
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i)?;
        let rel = entry.enclosed_name().ok_or_else(|| {
            invalid(format!(
                "unsafe path in archive: {}",
                entry.name_raw().escape_ascii()
            ))
        })?;
        let target = out.join(rel);
        if entry.is_dir() {
            std::fs::create_dir_all(&target)?;
            continue;
        }
        // shortcut: links are dropped, not recreated; resolve them inside `out` if asked.
        if entry.is_symlink() {
            continue;
        }
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)?;
        let copied = io::copy(&mut (&mut entry).take(budget + 1), &mut file)?;
        if copied > budget {
            return Err(invalid("archive unpacks to more than 16 GiB".into()));
        }
        budget -= copied;
        #[cfg(unix)]
        if let Some(mode) = entry.unix_mode() {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(std::fs::Permissions::from_mode(mode & 0o777 | 0o600))?;
        }
    }
    Ok(())
}

/// A workspace file as `Read + Seek`, one window per read.
struct WorkspaceFile<'a> {
    ws: &'a dyn Workspace,
    path: &'a str,
    pos: u64,
    len: u64,
}

impl Read for WorkspaceFile<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() || self.pos >= self.len {
            return Ok(0);
        }
        let limit = (buf.len() as u64).min(self.len - self.pos);
        let window = self.ws.read(
            self.path,
            ReadRequest {
                offset: self.pos,
                limit,
            },
        )?;
        // `read` may return one byte past the limit.
        let n = window.bytes.len().min(limit as usize);
        buf[..n].copy_from_slice(&window.bytes[..n]);
        self.pos += n as u64;
        Ok(n)
    }
}

impl Seek for WorkspaceFile<'_> {
    fn seek(&mut self, to: SeekFrom) -> io::Result<u64> {
        let pos = match to {
            SeekFrom::Start(at) => Some(at),
            SeekFrom::End(delta) => self.len.checked_add_signed(delta),
            SeekFrom::Current(delta) => self.pos.checked_add_signed(delta),
        };
        self.pos = pos
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "seek before the start"))?;
        Ok(self.pos)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};
    use zip::write::SimpleFileOptions;

    fn zip_of(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut out = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, bytes) in entries {
            if name.ends_with('/') {
                out.add_directory(*name, SimpleFileOptions::default())
                    .unwrap();
            } else {
                out.start_file(*name, SimpleFileOptions::default()).unwrap();
                out.write_all(bytes).unwrap();
            }
        }
        out.finish().unwrap().into_inner()
    }

    fn extract(dir: &Path, archive: &str, bytes: &[u8]) -> Result<String, String> {
        std::fs::write(dir.join(archive), bytes).unwrap();
        let registry = WorkspaceRegistry::default();
        registry.authorize(dir).unwrap();
        extract_zip(
            &to_canon(dir.join(archive)),
            &to_canon(dir),
            &WorkspaceEnv::Local,
            &registry,
            &FileIndexState::default(),
        )
    }

    fn no_staging_left(dir: &Path) {
        assert!(std::fs::read_dir(dir).unwrap().all(|e| !e
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with(".terax-")));
    }

    #[test]
    fn unpacks_beside_the_archive_without_replacing_anything() {
        let dir = tempfile::tempdir().unwrap();
        let dir = dir.path().canonicalize().unwrap();
        let bytes = zip_of(&[("a.txt", b"one"), ("src/", b""), ("src/b.rs", b"two")]);
        let first = extract(&dir, "site.ZIP", &bytes).unwrap();
        assert_eq!(first, to_canon(dir.join("site")));
        assert_eq!(std::fs::read(dir.join("site/a.txt")).unwrap(), b"one");
        assert_eq!(std::fs::read(dir.join("site/src/b.rs")).unwrap(), b"two");
        // Again: a copy name, the first folder untouched.
        let second = extract(&dir, "site.ZIP", &bytes).unwrap();
        assert_eq!(second, to_canon(dir.join("site copy")));
        no_staging_left(&dir);
    }

    #[test]
    fn one_top_folder_is_not_nested_again() {
        let dir = tempfile::tempdir().unwrap();
        let dir = dir.path().canonicalize().unwrap();
        let bytes = zip_of(&[("pkg/", b""), ("pkg/index.js", b"x")]);
        let created = extract(&dir, "download.zip", &bytes).unwrap();
        assert_eq!(created, to_canon(dir.join("pkg")));
        assert!(dir.join("pkg/index.js").is_file());
    }

    #[test]
    fn a_path_leaving_the_folder_is_refused_and_leaves_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let dir = dir.path().canonicalize().unwrap();
        let bytes = zip_of(&[("ok.txt", b"1"), ("../evil.txt", b"2")]);
        let error = extract(&dir, "bad.zip", &bytes).unwrap_err();
        assert!(error.contains("unsafe path"), "{error}");
        assert!(!dir.join("evil.txt").exists());
        assert!(!dir.join("bad").exists());
        no_staging_left(&dir);
    }

    #[test]
    fn an_archive_outside_the_workspace_or_not_a_zip_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let dir = dir.path().canonicalize().unwrap();
        assert!(extract(&dir, "plain.zip", b"not a zip").is_err());
        let other = tempfile::tempdir().unwrap();
        std::fs::write(other.path().join("x.zip"), zip_of(&[("a", b"1")])).unwrap();
        let registry = WorkspaceRegistry::default();
        registry.authorize(&dir).unwrap();
        let outside = extract_zip(
            &to_canon(other.path().canonicalize().unwrap().join("x.zip")),
            &to_canon(&dir),
            &WorkspaceEnv::Local,
            &registry,
            &FileIndexState::default(),
        );
        assert!(outside.unwrap_err().contains("outside"));
    }

    #[test]
    fn the_folder_is_named_after_the_archive() {
        assert_eq!(folder_name(Path::new("/a/.zip")), "archive");
        assert_eq!(folder_name(Path::new("/a/notes.tar")), "notes.tar");
    }
}
