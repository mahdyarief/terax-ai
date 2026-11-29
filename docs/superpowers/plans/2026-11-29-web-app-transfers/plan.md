# Web-app file transfers: upload files and folders, download files and folders (zip)

**Status (2026-11-29):** Plan approved, decisions D1–D4 settled (the user took every recommendation). Nothing implemented yet. Executor prompt: `agent-prompt.md`.

## Goal

A browser on `/app` can move files between the user's machine and the host
Terax runs on, as easily as a desktop file manager:

| Action | Today | After |
|---|---|---|
| Upload files | Drop onto the explorer root only. Each file goes through `fs_upload_file` as a JSON array of numbers (about 4x the file size), is held whole in memory, is capped by `MAX_WRITE_BYTES` (1 MiB), and **silently overwrites** a file with the same name. No progress, no cancel. | Drop onto any folder, or "Upload files…" from the context menu. Any size, with progress, cancel and retry. A name clash never overwrites without asking. |
| Upload a folder | Not possible: `dataTransfer.files` has no folder contents. | Drop a folder, or "Upload folder…" (the browser's folder picker). The tree arrives complete, including empty folders when dropped, and appears all at once. |
| Download a file | `downloadRemoteFile` works only for media, PDF, docx and xlsx (`asset_type` returns `None` for everything else, so a `.ts` or `.zip` file fails with 403). The whole file is read into memory. | Any file type, streamed from disk, resumable with Range. |
| Download a folder | Not possible. | One `.zip`, streamed while it is built: no temp file, no whole-folder buffer. |
| Download several selected items | Not possible. | One `.zip` holding them all. |

The desktop app is out of scope. It already has native drag-and-drop
(`useExplorerFileDrop` → `fs_copy`), and its files are already local.

## What the code has today (read before starting)

- `src/modules/explorer/FileExplorer.tsx:833-855`: the browser drop handler. It
  handles root-only drops, reads `file.arrayBuffer()`, and calls
  `invoke("fs_upload_file", { data: Array.from(...) })`.
- `src-tauri/src/modules/fs/mutate.rs:161-218`: `validate_upload_name`,
  `upload_file`, `fs_upload_file`. It uses `ws.write_atomic`, which replaces
  an existing file.
- `src/modules/explorer/lib/contextActions.ts:29-43`: `downloadRemoteFile`,
  which calls `asset_grant` and then follows an `<a download>` link to
  `/scheme/download/<session>/<path>?token=`.
- `src-tauri/src/modules/web_remote/app/schemes.rs:101-130`: the `download`
  scheme. It shares `assets::respond`, which returns a whole
  `Response<Vec<u8>>` and only serves types allowed by `asset_type`.
  `attachment_filename` replaces every non-ASCII character with `_`.
- `src-tauri/src/modules/web_remote/app/invoke.rs`:
  - `MAX_WRITE_BYTES = 1 MiB`.
  - Every invoke counts against the rate limit (120 per 10 s per device,
    `app/audit.rs`).
  - A booting page already uses about 110 of those (learning
    `2026-11-29-a-booting-app-page-nearly-uses-mahdy.md`).
- `src-tauri/src/modules/web_remote/server.rs:200,396`: the route table:
  `/scheme/*`, `/api/app/session`, `/api/app/invoke`.
  `Body = BoxBody<Bytes, Infallible>` (line 152), so a streamed response
  body is possible.
- `crates/terax-workspace-core/src/workspace.rs`, trait `Workspace`:
  - `import(source: &Path, dest_dir, rename_on_conflict) -> name` copies a
    **host** file or folder into the workspace.
  - It never replaces an existing entry, and the copy appears complete or
    not at all.
  - It picks "name copy", "name copy 2"… on conflict.
  - It works for local **and SSH** workspaces.
  - This is the key to the upload design.
- `Workspace::read_dir`, `metadata` and `read` are enough to walk and read a
  folder for the zip, on local and SSH workspaces.

## Best practices this plan follows

**Browser side**
1. **Pick files and folders with the platform's inputs.**
   - Files: `<input type="file" multiple>`.
   - Folders: `<input type="file" webkitdirectory>`. It works in Chrome,
     Edge, Brave, Firefox and Safari. Each `File` carries
     `webkitRelativePath`.
   - It omits empty folders. The drag-and-drop path below keeps them.
   - The showDirectoryPicker API is Chromium-only and needs a secure
     context. `/app` runs over plain HTTP on the LAN, so it must not be
     relied on.
2. **Read dropped folders through entries, synchronously in the drop
   handler.**
   - Call `item.webkitGetAsEntry()` for every `DataTransferItem` before the
     first `await`; the list empties after the event returns.
   - Walk `FileSystemDirectoryEntry.createReader().readEntries()` **in a
     loop until it returns an empty batch**: Chromium returns at most 100
     entries per call.
3. **Never load a whole file into memory.**
   - Send `Blob.slice()` chunks as raw `application/octet-stream` bodies,
     never JSON or base64.
4. **Make uploads resumable and observable.**
   - Each chunk says its byte offset, so a failed chunk is retried, not the
     whole file.
   - Progress is bytes acknowledged by the server, not bytes handed to the
     socket.
   - Cancel uses `AbortController` plus an abort request, so the host
     deletes the staging data.
5. **Bounded concurrency.**
   - Two to three chunks in flight per transfer, one transfer at a time per
     device by default.
   - A LAN or Tailscale link saturates well before that; more parallelism
     only adds memory and 429s.
6. **Download with a navigation, not `fetch` into a `Blob`.**
   - A hidden `<a download href=…>` (as today) lets the browser stream to
     disk, show its own progress, and resume.
   - `fetch()` + `URL.createObjectURL` holds the whole file or zip in tab
     memory.
7. **Name downloads correctly.**
   - Send `Content-Disposition: attachment; filename="ascii_fallback";
     filename*=UTF-8''<percent-encoded>` (RFC 6266 / RFC 5987), so
     "Laporan Q3 — final.pdf" keeps its name.

**Host side**
8. **Stage, then import atomically.**
   - Chunks land in a host-side staging folder
     (`<app cache>/web-uploads/<uploadId>/`), never in the destination.
   - `finish` calls `Workspace::import` once per top-level entry.
   - A folder therefore appears all at once, never half-uploaded.
   - A clash is resolved by `import`'s "name copy" rule, and SSH workspaces
     work unchanged.
9. **Validate every path segment on the host, never trust the browser.**
   - A relative path is split on `/` and each segment checked with the
     rules of `validate_upload_name`.
   - Also rejected: empty paths, `.`, `..`, absolute paths, NUL, and
     segments over 255 bytes.
   - On Windows hosts, reserved names (`CON`, `NUL`, `COM1`…), trailing dots
     and spaces are rejected too.
   - The staging path is built by joining checked segments only, and is
     confirmed to stay under the upload's own staging folder.
10. **Enforce limits before writing.**
    - `begin` declares every file and its size. The host refuses when:
      - the total exceeds the cap (D3);
      - the file count exceeds the cap;
      - the declared total exceeds free space in staging plus a margin.
    - Each chunk must fit its file's declared size; a chunk past the end
      is refused.
11. **Clean up always.**
    - Staging folders are removed on `finish`, `abort`, session end and
      service start.
    - A sweeper also removes any upload idle for more than 30 minutes.
12. **Stream zips; never build them on disk or in memory.**
    - A blocking worker walks the folder and writes zip entries into a
      bounded channel (for example 8 x 256 KiB). The response body reads
      from that channel.
    - Backpressure is natural: a slow browser slows the walk.
    - Use streaming zip entries (data descriptors) and Zip64, so files and
      archives over 4 GiB work.
    - Deflate text-like files; store already-compressed types (`zip`, `gz`,
      `png`, `jpg`, `mp4`, …) to save host CPU.
13. **Zip contents are safe and predictable.**
    - Entry names are relative to the downloaded folder, with `/`
      separators and no leading `/` or `..`.
    - Symlinks are not followed: a link becomes nothing (D4), so a link to
      `/etc` or outside the root cannot leak files.
    - Paths are confined to the authorized roots, exactly like reads today
      (`readable_in`, the secret-path policy).
    - An unreadable file is skipped and listed in a final `_errors.txt`
      entry, so one locked file does not fail a 2 GB archive halfway.
14. **Security parity with the rest of `/app`.**
    - New endpoints go through the same gate as `/api/app/invoke`:
      - paired-device cookie, Host/Origin check, `X-Terax-Remote: 1`;
      - the device's `app` grant, a live session, and the policy class:
        upload is `Write`, download is `Read`.
    - Upload and download ids are bound to the device and session that
      created them.
    - Transfers have their **own** rate budget (per-transfer chunk count,
      not the 120-per-10-s command budget), so a 1 GB upload neither trips
      the limiter nor starves the app's own commands.
    - Nothing here weakens pairing, grants, CSP or the Host/Origin checks.

## Design

### Upload protocol (new endpoints, not invoke)

Raw bodies need a route of their own: invoke is JSON, capped at 1 MiB, and
rate-limited per command.

| Request | Body | Answer |
|---|---|---|
| `POST /api/app/upload` | JSON `{ session, destDir, workspace, conflict: "rename" \| "fail", files: [{ path, size }], dirs: [path] }` | `{ uploadId, chunkSize }` or 4xx with the reason (bad path, too large, not authorized, no space) |
| `PUT /api/app/upload/<id>?file=<index>&offset=<n>` | raw bytes, at most `chunkSize` (8 MiB) | `{ received }`, the file's acknowledged bytes; 409 with `{ received }` when the offset is not where the host is, so the browser resumes from there |
| `POST /api/app/upload/<id>/finish` | none | `{ entries: [{ name, path }] }`: the names given, after "copy" renames |
| `DELETE /api/app/upload/<id>` | none | 204; staging removed |

- **File indexes, not paths, in chunk requests.** The path was validated once
  at `begin`; chunks cannot smuggle a new one.
- **Writes are sequential per file.** A chunk at the wrong offset gets 409,
  so retries and duplicates are harmless.
- `destDir` must pass `resolve_authorized_root` at `begin` and again at
  `finish` (the root may have been revoked in between).
- On `finish`, files must be complete (`received == size`), or the request
  is refused. Then the host imports the top-level entries into `destDir`
  with `rename_on_conflict = (conflict == "rename")`, and calls
  `note_changed_in` so the explorer and file index refresh.

### Download protocol

| Request | Answer |
|---|---|
| invoke `fs_download_grant { paths: [..], workspace }` (class `Read`) | a one-time token, valid 60 s, bound to the device and session, listing the confined paths and what to send: `file` (one regular file) or `zip` (a folder, or several entries) |
| `GET /api/app/download/<token>/<name>` | **file:** streamed bytes, `Content-Length`, `Accept-Ranges: bytes`, Range → 206. **zip:** a streamed `application/zip`, chunked, no length. Both send `Content-Disposition` with `filename*`. |

- The name in the URL is cosmetic: it makes the browser's download list and
  "Save as" show it. The token alone decides what is sent.
- **The zip name:**
  - one folder `src` → `src.zip`;
  - several items → `<parent folder>.zip`, or `terax-download.zip` when they
    share no parent.
- The current `download` scheme and `asset_grant` stay for previews. The
  explorer's "Download" moves to the new endpoint, which fixes the
  media-only bug.

### UI

- Explorer context menu:
  - on a folder or the empty area: **Upload files…**, **Upload folder…**;
  - on any entry or selection: **Download** (one file → the file; a folder
    or a selection → zip, labelled "Download as zip").
  - Shown only in the browser runtime (`isRemoteRuntime()`).
- **Drop target is the folder under the pointer**, using the same `dirAt`
  logic the desktop drop uses. It is highlighted while dragging (the
  existing `externalTargetDir` ring).
- **Transfers toast / panel.** One toast per transfer: name, `12.4 / 80 MB`,
  a bar, speed and time left, and **Cancel**. On a clash with
  `conflict: "fail"`, it asks **Keep both** (rename) / **Cancel**.
- The page warns on `beforeunload` while an upload is running. A reload
  aborts it, and the sweeper cleans the host.

## Decisions (settled 2026-11-29; do not re-ask)

- **D1 · Zip crate: approved.** Add the `zip` crate to `src-tauri/Cargo.toml`
  (package `terax`) with `default-features = false` and only the
  `deflate-flate2` feature. Write archives with `ZipWriter::new_stream` on
  a non-seekable writer, using data descriptors and Zip64 where needed.
  flate2 1.1 is already in `Cargo.lock` as a build-time dependency through
  `tauri-codegen`; this makes it a runtime one. No other new dependency is
  approved: anything else needs the user's OK.
- **D2 · Name clash: Keep both.** `conflict` defaults to `"rename"`, and
  `Workspace::import` gives "name copy", "name copy 2". An upload never
  overwrites. The protocol keeps `"fail"` for the clash prompt, but the UI
  sends `"rename"` by default.
- **D3 · Limits are constants in v1, not Settings.**
  - `MAX_UPLOAD_TOTAL_BYTES = 10 GiB`;
  - `MAX_UPLOAD_FILES = 50_000`;
  - `MAX_ZIP_ENTRIES = 200_000`;
  - `UPLOAD_CHUNK_BYTES = 8 MiB` (returned by `begin` as `chunkSize`);
  - `UPLOAD_IDLE_TIMEOUT = 30 min`;
  - `DOWNLOAD_TOKEN_TTL = 60 s`.
- **D4 · Folder zip: everything except symlinks.** Nothing is filtered by
  `.gitignore` or by name. Symlinks are skipped (not followed), and
  unreadable files are listed in `_errors.txt`.

## Tasks

Each task: tests first (red), implement (green), `trail check`, commit and
push on `dydev`. Rust tests run with `cargo test --lib -q -- <filter>`; never
`cargo fmt`. TS tests run with `pnpm exec vitest run <path>`. Never
`biome format --write` existing files; keep CRLF.

### Task 1: Rust: safe relative upload paths

- `src-tauri/src/modules/fs/upload_path.rs` (new):
  - `pub fn checked_relative(path: &str, windows_rules: bool) -> Result<Vec<String>, String>`;
  - `pub fn staging_join(root: &Path, segments: &[String]) -> PathBuf`.
- Tests:
  - `a/b/c.txt` passes;
  - `../x`, `/etc/passwd`, `a//b`, `a/./b`, `C:\x`, `a\0b`, a 256-byte
    segment, `CON.txt` and `name.` (Windows rules) all fail;
  - a valid path joined under a temp root stays under it.
- `validate_upload_name` becomes a call to it with one segment, so existing
  tests keep passing.

### Task 2: Rust: upload sessions (staging, chunks, finish, abort, sweep)

- `src-tauri/src/modules/web_remote/app/upload.rs` (new): `UploadState`, a
  map of id → `Upload { device, session, dest_dir, workspace, conflict,
  files: Vec<Staged { rel, size, received, file: File }>, dirs, last_seen }`.
- Pure core functions with unit tests and no HTTP:
  - `begin`: limits, path checks, free-space check;
  - `write_chunk`: offset rules, 409 handling, size overflow;
  - `finish`: incomplete files are refused; on success, import with
    rename/fail;
  - `abort`; `sweep(now)`.
- Tests:
  - two files and an empty dir upload, then import into a temp workspace;
    a clash gives "name copy";
  - a chunk at a wrong offset gets 409 with the right `received`;
  - an over-size chunk is refused;
  - an incomplete `finish` is refused;
  - `abort` and `sweep` remove the staging folder;
  - another device's id is refused.

### Task 3: Rust: upload routes behind the `/api/app` gate

- `server.rs`: route `/api/app/upload` and `/api/app/upload/*` to `upload.rs`
  handlers. Reuse the session, device and grant checks of `handle_invoke`,
  extracted into a shared `authorize_app_request(deps, &request, class)`.
- The chunk body is read with `Limited::new(body, chunk_size)`.
- Transfers use their own limiter (for example 64 chunk requests per 10 s per
  device), not the command limiter.
- Policy: add a `Transfer` entry to the policy tests, or document that the
  upload routes check `CommandClass::Write`. Add a policy test that a
  device without the `app` grant cannot begin an upload.
- Live-style test in `live_tests.rs`: begin → two chunks → finish over real
  HTTP on a loopback port, then check the file.

### Task 4: Rust: download grant and streamed responses

- `fs_download_grant` command (class `Read`, registered in `lib.rs`,
  classified in `policy.rs`). Paths are confined with the same checks as
  `asset_grant`.
- `GET /api/app/download/<token>/<name>`:
  - **file:** stream with `Workspace::read` in 256 KiB slices over a bounded
    channel; Range → 206; HEAD.
  - **zip:** a blocking walker plus `ZipWriter::new_stream` writing into the
    channel-backed `Write`; Zip64; store or deflate by extension;
    `_errors.txt` for skipped files; symlinks skipped.
- `content_disposition(name)` with an ASCII fallback plus `filename*`.
  Replaces `attachment_filename` for the new route.
- Tests:
  - the zip of a temp tree (nested dir, empty dir, a symlink pointing
    outside the tree, an unreadable file) unzips to exactly the expected
    entries plus `_errors.txt`;
  - a 5 GiB sparse file gets a Zip64 entry (test marked `#[ignore]` if it
    is slow);
  - a Range on a file returns 206 with the right bytes;
  - a token from another device is refused;
  - the token expires.

### Task 5: TS: transfer client

- `src/modules/web-remote/transfers/upload.ts`:
  - `planUpload(input)` turns `File[]` (picker) or entries (drop) into
    `{ files: [{ path, size, blob }], dirs }`;
  - `runUpload(plan, destDir, { onProgress, signal, fetch })` runs the
    protocol: chunking, 2 chunks in flight, retry with backoff on network
    errors and 429/503, resume from `received` on 409, `DELETE` on abort.
- `src/modules/web-remote/transfers/dropEntries.ts`:
  `collectDropEntries(dataTransfer)` takes the entries synchronously, then
  walks them with the `readEntries` loop.
- `src/modules/web-remote/transfers/download.ts`: `downloadPaths(paths)`
  calls `fs_download_grant`, then follows a hidden `<a download>`.
- Tests (vitest, fake `fetch` and fake entries):
  - a 20 MiB blob goes out in 3 chunks at the right offsets;
  - a failed chunk is retried once;
  - on a 409 the upload resumes at `received`;
  - an abort sends `DELETE` and stops;
  - a 250-entry folder read in 100-entry batches yields all 250;
  - empty folders from a drop land in `dirs`;
  - `webkitRelativePath` files keep their tree.

### Task 6: TS: explorer UI and the transfers toast

- `FileExplorer.tsx`:
  - replace the root-only drop with a drop on the folder under the pointer;
  - add the context menu items (upload files, upload folder, download /
    download as zip);
  - add hidden `<input type="file" multiple>` and
    `<input type="file" webkitdirectory>`.
- `src/modules/web-remote/transfers/TransferToast.tsx`: progress, speed,
  time left, cancel, and the clash choice when `conflict: "fail"`.
- A `beforeunload` guard while an upload runs.
- Remove `fs_upload_file`'s browser use. Keep the command for a release,
  then remove it in a follow-up.
- Tests: the menu shows upload items only in the remote runtime; the toast
  formats progress (`formatTransfer`, a pure function).

### Task 7: docs, learning, plan status

- Update this plan's status and save a learning on the staging-plus-import
  design and the `readEntries` batch trap.
- Note the `asset_type` media-only finding in that learning as the reason
  downloads moved off the asset scheme.

### Task 8: live checks on aspirexc (fastmcp-browser in Brave, or Playwright)

Tell the user before restarting `terax-remote`; it closes its shells.

1. Upload 3 files (one 200 MB) by drop onto a subfolder: all three land
   there, the progress toast moves, and the host's RSS stays flat (no
   200 MB jump).
2. Upload a folder with nested and empty dirs via "Upload folder…" and by
   drag: the same tree on the host (`find` diff). The empty dirs from the
   drag are present.
3. Upload over an existing name: the result is "name copy" and the original
   is unchanged (checksum).
4. Cancel a 1 GB upload halfway: nothing in the destination, and the staging
   folder is gone within seconds.
5. Download a `.ts` file (fails today), a 1 GB file (RSS flat, the browser
   shows progress), a folder (unzips to an identical tree), and a 3-item
   selection (one zip).
6. A file with a non-ASCII name downloads with its real name.
7. A second paired device without the `app` grant gets 403 on every upload
   and download route.
8. While a 1 GB upload runs, the terminal stays responsive, and no 429 shows
   in the app's own commands.

## Risks and watch-outs

- **SSH workspaces:** staging is on the host running Terax, then `import`
  copies it over SSH. A 1 GB upload to an SSH workspace takes two hops.
  Acceptable for v1; say so in the toast ("Copying to <server>…" after the
  upload).
- **Disk space:** staging needs the upload's size free on the host's cache
  disk. `begin` checks it.
- **Proxies:** some reverse proxies buffer or cap request bodies (nginx
  `client_max_body_size` defaults to 1 MiB). 8 MiB chunks over a direct
  Tailscale or LAN link are fine. Behind a proxy, the chunk size (returned
  by `begin`) can be lowered without client changes.
- **`webkitdirectory` omits empty folders.** Only drag-and-drop preserves
  them. Document it in the menu item's tooltip.
- **Zip of a folder that changes while zipping:** each file is read as it is
  at that moment. A file that shrinks mid-read is ended at its new size and
  noted in `_errors.txt`.
- **Rate limits:** chunk requests must not count against the command limiter
  (learning `2026-11-29-a-booting-app-page-nearly-uses-mahdy.md`), or a
  large upload makes the app's own commands fail.
