---
title: "Downloads stream from a token route, and readEntries caps at 100 per call"
author: Mahdy
date: 2026-11-29
branch: dydev
cost: { minutes: 40, tokens: 90000 }
id: l-cd5fb2a1
scope: repo
status: active
src: agent
touches:
  - src-tauri/src/modules/remote/mod.rs
  - src-tauri/src/modules/ssh_commands_guard_tests.rs
  - src-tauri/src/modules/web_remote/app/download.rs
  - src-tauri/src/modules/web_remote/server.rs
  - src/modules/web-remote/transfers/download.ts
  - src/modules/explorer/lib/transferMenu.ts
---

## Decided
- A download is two steps: `fs_download_grant` (a `Read` command) turns file/folder paths into a 128-bit token bound to the device and page session (60 s, single use for a zip), then a plain browser navigation to `/api/app/download/<token>/<name>` streams the bytes. The GET cannot send `X-Terax-Remote` (a hidden `<a download>` is a navigation), so it does not ask for it; the token is what authorizes, and the report checks the device still has the app grant.
- Files stream in 256 KiB slices with `Range`/206 and `Content-Length`, so the browser can resume and the host never holds the file. Folder and multi-selection downloads are one streamed zip: a blocking walker writes into a bounded channel (8 slots) while the response drains it, with `ZipWriter::new_stream` so nothing seeks.
- The walker skips symlinks, skips `.env`-class names through `readable_in_workspace`, and lists skipped unreadable files in `_errors.txt` instead of failing the archive halfway; it stops at `MAX_ZIP_ENTRIES` with a note in that file. Already-compressed extensions are stored, the rest deflated.

## Tried and ruled out
- Reusing `asset_grant` + the `download:` scheme for the explorer's Download item: `asset_type` only accepts media, so a `.ts`/`.rs` download was refused, and `respond` buffers the whole file into memory before sending. The asset scheme stays for previews; downloads get their own route.
- Buffering a zip in memory or in a temp file before responding: a 5 GiB folder then costs the host 5 GiB of disk or RAM and the browser sees nothing until the end.
- Counting download slices against the command limiter: a 1 GB file is thousands of slice reads. Transfers have their own 64-per-10-s budget, like uploads.

## Watch out
- `read_dir` on the remote agent returns at most 100 entries per call; the walker must keep asking with `readEntries` (offset) until a short page, or a large folder silently zips only its first 100 names.
- `zip 9.9` changed `ZipFile::name()` to return `ZipResult<Cow<str>>`; read-back tests must `unwrap()` it.
- The zip stream is a chunked body; a raw-socket test that reads to EOF sees chunk framing, not bytes — decode it (the `dechunk` helper in `download.rs` tests) or parse the zip and fail with `FileNotFound`.
- Confinement compares path spellings exactly: a test source must be canonicalized, or every file is "skipped" into `_errors.txt`.
- A dropped receiver surfaces as `BrokenPipe` inside `ZipWriter::drop`, which logs a `failed to finalize archive` warning; that is the browser going away, not a bug.

In the code: src-tauri/src/modules/web_remote/app/download.rs, app/transfers.rs, src-tauri/src/modules/web_remote/server.rs, src/modules/web-remote/transfers/download.ts, src/modules/explorer/lib/transferMenu.ts
