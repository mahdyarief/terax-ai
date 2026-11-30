# Web-app file transfers: upload files and folders, download files and folders (zip)

**Status (2026-11-29):** Phase 1 and 2 implemented (bf1faba…cbce084), reviewed (fixes 7e8aad3, c094be5, 10bf3a9, cd72a2d) and stage E run on aspirexc: 8 of 8 scenarios pass (results under Stage E). Follow-ups on the user's word, deployed in c851567: a started single-file download can resume for 1 hour (D3 amended, b31bd07), and transfers belong to the device, not the page session, so a second /app tab no longer cancels them (c851567, checked live).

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
  - `DOWNLOAD_TOKEN_TTL = 60 s`;
  - `DOWNLOAD_RESUME_WINDOW = 1 h` (amended after stage E, on the user's
    word): once a single-file token's first GET starts the download, it
    stays good for an hour from then, so the browser's resume works. Same
    device and page session only; zip tokens stay single-use.
- **D4 · Folder zip: everything except symlinks.** Nothing is filtered by
  `.gitignore` or by name. Symlinks are skipped (not followed), and
  unreadable files are listed in `_errors.txt`.

## Tasks

The work is split into two phases. **The executor agent implements both,
in order, and does no live testing**: no deploy, no service restarts, no
browser. It proves each task with unit and integration tests on this
machine (and on aspirexc for unix-only Rust tests). After Phase 2 the
reviewer reviews every commit, deploys once, and runs the end-to-end
checks (stage E below).

Rules for every task:
- Tests first (RED), then the code (GREEN).
- Then `trail check`, then commit and push on `dydev`.
- Update the **Status** line at the top of this plan in the same commit.
- Rust tests: `cargo test --lib -q -- <filter>`. Never `cargo fmt`.
- TS tests: `pnpm exec vitest run <path>`. Never `biome format --write`
  existing files. Keep CRLF.

---

## Phase 1: upload files and folders

At the end of Phase 1, a browser on `/app`:
- drops files or folders onto any explorer folder, or uses
  "Upload files…" / "Upload folder…";
- sees progress and can cancel;
- the tree lands atomically on the host, any size, never overwriting.

### Task 1.1: Rust: safe relative upload paths — ✅ done (`bf1faba`)

- `src-tauri/src/modules/fs/upload_path.rs` (new), registered in
  `fs/mod.rs`:
  - `pub fn checked_relative(path: &str, windows_rules: bool) -> Result<Vec<String>, String>`;
  - `pub fn staging_join(root: &Path, segments: &[String]) -> PathBuf`.
- Tests:
  - `a/b/c.txt` passes;
  - these fail: `""`, `../x`, `/etc/passwd`, `a//b`, `a/./b`, `C:\x`,
    `a\0b`, a 256-byte segment;
  - with Windows rules, `CON.txt`, `com1`, `name.` and `name ` also fail;
  - a valid path joined under a temp root stays under it.
- `validate_upload_name` calls `checked_relative` with one segment.
  Existing `upload_file` tests keep passing.

### Task 1.2: Rust: upload sessions (staging, chunks, finish, abort, sweep) — ✅ done (`f28d886`)

- `src-tauri/src/modules/web_remote/app/upload.rs` (new): `UploadState`,
  a `Mutex` map of id → `Upload { device, session, dest_dir, workspace,
  conflict, files: Vec<Staged { segments, size, received }>, dirs,
  staging_root, last_seen }`.
- Staging root: `<app cache dir>/web-uploads/<uploadId>/`.
  Ids: 128-bit random hex.
- The constants from D3 live here: `MAX_UPLOAD_TOTAL_BYTES`,
  `MAX_UPLOAD_FILES`, `UPLOAD_CHUNK_BYTES`, `UPLOAD_IDLE_TIMEOUT`.
- Pure core, no HTTP, each unit-tested:
  - **`begin(req, owner, now)`:** checks every path (1.1), the limits, and
    `resolve_authorized_root(dest_dir)`. It checks free space on the
    staging disk is at least the total plus 64 MiB, then creates the
    staging dirs and empty files.
  - **`write_chunk(id, owner, file_index, offset, bytes, now)`:**
    - the offset must equal `received`; otherwise `Conflict { received }`;
    - `offset + len` must not exceed `size`.
    - It appends, then fsyncs on the last chunk of a file.
  - **`finish(id, owner)`:**
    - every file must be complete, and `dest_dir` is re-authorized;
    - then `Workspace::import(staging/<top>, dest_dir, conflict == Rename)`
      for each top-level entry, and `note_changed_in`;
    - it returns the final names, then removes the staging folder.
  - **`abort(id, owner)`:** removes the staging folder.
  - **`sweep(now)`:** removes uploads idle past the timeout.
  - **`clear_all()`:** used at service start and listener stop. It also
    deletes any leftover `web-uploads/*` from a previous run.
- Tests, each on a temp workspace:
  - two files and an empty dir upload, then import;
  - a clash gives "name copy" and the original is unchanged;
  - a wrong offset gets `Conflict` with the right `received`;
  - an over-size chunk is refused;
  - an incomplete `finish` is refused;
  - `abort` and `sweep` remove staging;
  - another device's or session's id is refused;
  - more than `MAX_UPLOAD_FILES` files, or more than the total, is refused
    at `begin`;
  - `clear_all` removes a leftover folder.

### Task 1.3: Rust: upload routes behind the `/api/app` gate — ✅ done (`2fbdbc5`)

- Extract the session, device, grant and policy-class checks of
  `handle_invoke` into `authorize_app_request(deps, &request, class) ->
  Result<Caller, Response>`. `handle_invoke` uses it; its tests stay green.
- Routes in `server.rs`, all checked as `CommandClass::Write`:
  - `POST /api/app/upload`;
  - `PUT /api/app/upload/<id>?file=<i>&offset=<n>` (body read with
    `Limited::new(body, UPLOAD_CHUNK_BYTES)`);
  - `POST /api/app/upload/<id>/finish`;
  - `DELETE /api/app/upload/<id>`.
- **Transfer limiter** separate from the command limiter: 64 chunk requests
  per 10 s per device. Add a test that chunk requests never touch the
  command limiter's count.
- The sweeper runs on the existing server tick, or a 60 s interval.
  `clear_all` runs on listener start and stop, and session end aborts that
  session's uploads.
- Tests:
  - an integration test in `live_tests.rs` (loopback port, real HTTP):
    begin → two chunks → finish, then the file is on disk with the right
    bytes;
  - a device without the `app` grant gets 403 on all four routes;
  - a missing `X-Terax-Remote` or a wrong Origin gets 403;
  - a chunk for another device's upload gets 404.

### Task 1.4: TS: upload client and dropped-folder reader — ✅ done (`46b1354`)

- `src/modules/web-remote/transfers/uploadPlan.ts`:
  - `planFromFiles(files: File[])` (picker; keeps `webkitRelativePath`);
  - `planFromEntries(entries)` (drop).

  Both return `{ files: [{ path, size, blob }], dirs: string[] }`.
- `src/modules/web-remote/transfers/dropEntries.ts`:
  `collectDropEntries(dataTransfer)`.
  - It calls `webkitGetAsEntry()` for every item **synchronously**, then
    walks the entries.
  - It loops `readEntries()` until an empty batch.
- `src/modules/web-remote/transfers/upload.ts`:
  `runUpload(plan, destDir, { workspace, onProgress, signal, fetch?, sleep? })`.
  It runs the protocol:
  - slices by `chunkSize` from `begin`, with 2 chunks in flight (files in
    order);
  - retries a network error, 429 or 503 with backoff (250 ms … 3 s,
    6 tries);
  - on 409, resumes at `received`;
  - on abort, sends `DELETE` and rejects with `AbortError`;
  - resolves with `finish`'s entries.
- Tests (fake `fetch`, fake entries):
  - a 20 MiB blob goes out in 3 chunks at offsets 0, 8, 16 MiB;
  - a failed chunk is retried;
  - after a 409 the upload resumes;
  - an abort sends `DELETE`;
  - 250 entries read in batches of 100 all arrive;
  - empty dropped folders land in `dirs`;
  - picker files keep their tree;
  - progress is monotonic and ends at the total.

### Task 1.5: TS: explorer upload UI and the transfers toast — ✅ done (`d3eca11`)

- `src/modules/web-remote/transfers/TransferToast.tsx` plus a pure
  `formatTransfer({ done, total, startedAt, now })`, which gives
  `12.4 / 80 MB · 3.1 MB/s · 20 s left`.
  - It shows a bar and **Cancel**.
  - After `finish` it says where the entries landed.
  - For an SSH workspace it says "Copying to <host>…" between the last
    chunk and `finish`.
- `FileExplorer.tsx`:
  - The browser drop targets the folder under the pointer, with the
    `dirAt` / `externalTargetDir` highlight, and uses `collectDropEntries`.
  - Context menu items on a folder and on the empty area: **Upload files…**
    and **Upload folder…** (shown only when `isRemoteRuntime()`). They use
    hidden `<input type="file" multiple>` and
    `<input type="file" webkitdirectory>`. The folder item's tooltip says
    empty folders come only by drag and drop.
  - After `finish`, it calls `tree.refresh(destDir)`.
- A `beforeunload` guard while an upload runs.
- The browser no longer calls `fs_upload_file`. The command stays for now;
  add a `// Deprecated: the browser uses /api/app/upload` comment.
- Tests:
  - `formatTransfer` covers progress, speed, ETA and zero cases;
  - the upload menu items render only in the remote runtime;
  - a drop on a subfolder row targets that folder.

### Task 1.6: Phase 1 wrap-up — ✅ done (`e62acd6`)

- Save the learning on the staging-then-`import` design: atomic folders,
  "name copy", SSH for free, and why chunk requests have their own limiter.
- Run every Rust test with a `web_remote`, `fs` or `upload` filter, and
  every vitest under `src/modules/web-remote` and `src/modules/explorer`.
- Status line: "Phase 1 done (commits …), Phase 2 next."

---

## Phase 2: download files and folders (zip)

At the end of Phase 2, any file downloads streamed, whatever its type. A
folder or a multi-selection downloads as one streamed zip.

### Task 2.1: Rust: download grant and streamed single-file download — ✅ done (`f9b5e39`)

- Add the zip crate now (D1), from `src-tauri/`:

      cargo add -p terax zip --no-default-features --features deflate-flate2

  Read its `write.rs` before coding: the API changes between majors.
- `src-tauri/src/modules/web_remote/app/download.rs` (new):
  - `DownloadGrants`: token → `{ device, session, workspace, kind: File |
    Zip, paths, name, expires }`;
  - `DOWNLOAD_TOKEN_TTL = 60 s`.
- Command `fs_download_grant { paths, workspace } -> { token, name, kind }`:
  - class `Read`, registered in `lib.rs`, classified in `policy.rs`, with a
    policy test;
  - paths confined with the same checks as `asset_grant` (`readable_in`,
    authorized roots, secret-path policy);
  - one regular file → `File`; a folder or several paths → `Zip`.
- `GET /api/app/download/<token>/<name>` (gate class `Read`):
  - **File:** streamed in 256 KiB slices through a bounded channel into
    the response `Body`. It sends `Content-Length`,
    `Accept-Ranges: bytes`, answers Range with 206, and supports HEAD.
  - The token is reusable until it expires, so the browser can resume;
    `Zip` tokens are single-use.
- `content_disposition(name)`: `attachment; filename="<ascii fallback>";
  filename*=UTF-8''<pct-encoded>`.
- Tests:
  - the grant refuses a path outside the authorized roots and a
    secret path;
  - another device's token gets 404;
  - an expired token gets 404;
  - a `.ts` file (refused by today's `asset_type`) downloads;
  - Range `bytes=5-9` gives 206 with those bytes;
  - `content_disposition("Laporan Q3 — final.pdf")` has both forms.

### Task 2.2: Rust: streamed folder zip — ✅ done (`f9b5e39`; disconnect and Zip64 tests in `d6b32bc`)

- In `download.rs`, a blocking walker with `ZipWriter::new_stream` writing
  into a channel-backed `Write` (8 slots of 256 KiB, so a slow browser
  slows the walk).
  - Entry names are relative, with `/` separators. Multi-select zips
    prefix each top-level entry with its own name.
  - Store for `zip gz tgz bz2 xz 7z rar png jpg jpeg gif webp mp4 mov webm
    mp3 m4a pdf docx xlsx`; deflate for everything else.
  - Zip64 when needed.
  - Symlinks are skipped, never followed (D4).
  - Unreadable files and files that change size mid-read go to a final
    `_errors.txt`.
  - It stops at `MAX_ZIP_ENTRIES` and notes it in `_errors.txt`.
  - It stops promptly when the client disconnects (the channel send
    fails).
- Zip name:
  - one folder `src` → `src.zip`;
  - several items → `<common parent>.zip`, else `terax-download.zip`.
- Tests:
  - a temp tree with a nested dir, an empty dir, a symlink pointing out of
    the tree and an unreadable file (unix: `chmod 000`, run on aspirexc)
    unzips (read back with the same crate) to exactly the expected entries
    plus `_errors.txt`;
  - a deflated text file and a stored `.png` round-trip byte-exact;
  - a multi-select zip has both prefixes;
  - dropping the receiver mid-stream ends the walker;
  - a sparse 5 GiB file gets a Zip64 entry (`#[ignore]` if slow, run once
    on aspirexc).

### Task 2.3: TS: download client and menu — ✅ done (`50a7b63`)

- `src/modules/web-remote/transfers/download.ts`: `downloadPaths(paths,
  workspace)` calls `fs_download_grant`, then follows a hidden
  `<a download href="/api/app/download/<token>/<encoded name>">`.
- Explorer context menu:
  - **Download** for one file;
  - **Download as zip** for a folder or a multi-selection;
  - browser runtime only.
- `downloadRemoteFile` in `contextActions.ts` is replaced at its call
  sites. Keep `asset_grant` and the `download` scheme for previews.
- Tests:
  - the href is built and URL-encoded;
  - the menu shows "Download as zip" for a folder or a multi-selection;
  - nothing renders on desktop.

### Task 2.4: Phase 2 wrap-up — ✅ done (`cbce084`)

- Save the learning on the `readEntries` 100-per-batch trap, and on why
  downloads left the asset scheme (`asset_type` is media-only, and
  `respond` buffers whole files).
- Run the **full** Rust suite once, then the full vitest suite (not at the
  same time).
  - `pnpm exec tsc --noEmit -p .` is clean.
  - Lint shows no new findings against HEAD.
  - Unix-only tests are green on aspirexc.
- Status line: "Phase 1 and 2 implemented (commits …). Waiting for review
  and stage E."
- Report to the user in Indonesian, then stop. Do not deploy.

---

## Stage E: review and end-to-end checks (the reviewer, not the executor) — ✅ done (2026-11-29, build c094be5)

Runnable form: `stage-e-checklist.md`, with `stage-e/up.sh` and
`stage-e/down.sh`. It restarts `terax-remote` twice, and each restart closes
the browser's shells.

The reviewer:
- reads every commit of Phases 1 and 2 and fixes or sends back findings;
- builds on aspirexc and deploys once (after telling the user: a restart
  closes `terax-remote`'s shells);
- then runs the scenarios below with fastmcp-browser (Brave) or
  Playwright, and records the results here.

1. Upload 3 files (one 200 MB) by drop onto a subfolder: all three land
   there, the toast shows progress, and the host's RSS stays flat.
2. Upload a folder with nested and empty dirs, via "Upload folder…" and by
   drag:
   - the same tree on the host (`find` diff);
   - the empty dirs are present from the drag.
3. Upload over an existing name: the result is "name copy", and the
   original's checksum is unchanged.
4. Cancel a 1 GB upload halfway: nothing in the destination, and staging is
   gone within seconds.
5. Download:
   - a `.ts` file (fails today);
   - a 1 GB file (RSS flat, the browser shows progress);
   - a folder (unzips to an identical tree);
   - a 3-item selection (one zip with three prefixes).
6. A non-ASCII file name downloads with its real name.
7. The Playwright device with the `app` grant revoked gets 403 on every
   upload and download route; the grant is restored afterwards.
8. During a 1 GB upload the terminal stays responsive, and the app's own
   commands get no 429.

### Results (2026-11-29, build `c094be5` on aspirexc)

Run by the reviewer: protocol checks over real HTTP from Windows (Node,
the "Playwright check" device), UI checks in headless Chromium on `/app`.
The Linux-only unit tests ran first in a throwaway worktree: 235 passed, 0
failed, 3 ignored.

| # | Scenario | Result |
|---|---|---|
| 1 | 3 files (one 200 MB) into a subfolder | ✅ sha256 match, 19.3 s (10.4 MB/s over Tailscale); host RSS +38 MB peak |
| 1 | Drop onto a subfolder row (UI) | ✅ lands in that subfolder |
| 2 | Folder with nested and empty dirs (API, and "Upload folder…" in the UI) | ✅ identical tree, empty dirs kept |
| 3 | Upload over an existing name | ✅ "a copy.txt", original unchanged |
| 4 | Cancel a 1 GB upload at 512 MB | ✅ DELETE 204, nothing in the destination, staging removed |
| 5 | `.ts` file | ✅ 200, exact bytes |
| 5 | 1 GB file | ✅ byte-exact, Content-Length set; host RSS +5 MB peak |
| 5 | Range | ✅ 206 `bytes 5-9/…`; bad range 416; other device 401. After the 60 s TTL a resume got 404: fixed afterwards, a started file download now resumes for 1 hour |
| 5 | Folder → zip | ✅ `tree.zip`, symlink skipped, empty dirs kept; UI "Download as zip" gives `e2e-ui.zip` |
| 5 | 3-item selection | ✅ one zip with `a.txt`, `util.ts`, `tree/…`; the zip token works once (second GET 404) |
| 6 | Non-ASCII name | ✅ `filename*=UTF-8''Laporan%20Q3%20%E2%80%94%20final%2Etxt` with an ASCII fallback |
| 7 | Device without the `app` grant | ✅ 403 on session, begin, chunk, finish, abort, `fs_download_grant` and the download GET |
| 8 | Commands during a 1 GB upload | ✅ 303 × 200, no 429; p50 16 → 90 ms, max 461 ms, from the shared uplink, not a server stall |

Review fixes: upload work moved to a blocking worker and chunk writes moved
outside the shared lock (7e8aad3); a refused download shows a toast
(c094be5); `workspace` is optional in begin (10bf3a9); found on the way,
`crypto.randomUUID` threw on every plain-HTTP `/app` load (cd72a2d).

Left behind: a paired device `stage-e-nogrant` with no grants and no
cookie (deleted). It can be removed from `remote-devices.json` at the next
restart.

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
