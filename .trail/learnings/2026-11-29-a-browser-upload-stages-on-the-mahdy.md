---
title: "A browser upload stages on the host then imports once, and chunks get their own rate budget"
author: Mahdy
date: 2026-11-29
branch: dydev
cost: { minutes: 48, tokens: 164435 }
id: l-20201478
scope: repo
status: active
src: agent
touches:
  - docs/superpowers/plans/2026-11-29-web-app-transfers/plan.md
  - src-tauri/src/modules/fs/mutate.rs
  - src/modules/explorer/FileExplorer.tsx
  - src/modules/explorer/lib/dropTarget.test.ts
  - src/modules/explorer/lib/dropTarget.ts
  - src/modules/explorer/lib/transferMenu.ts
  - src/modules/explorer/lib/useExplorerFileDrop.ts
  - src/modules/web-remote/transfers/TransferToast.tsx
  - src/modules/web-remote/transfers/format.test.ts
  - src/modules/web-remote/transfers/format.ts
---

## Decided
- An upload is declared with relative paths and sizes; the host checks every path segment once (`fs/upload_path.rs`), stages the chunks in `<app cache>/web-uploads/<uploadId>/`, and only `finish` writes into the destination, through `Workspace::import`, one call per top-level entry.
- That gives three things for free: a folder appears all at once (never half-uploaded), a clash becomes "name copy" instead of an overwrite (`rename_on_conflict`), and an SSH workspace needs no extra code because the copy is the backend's own, over SSH.
- Chunk requests use a separate per-device budget (64 per 10 s). A 1 GB upload sends hundreds of chunks; counting them against the 120-per-10-s command limit would starve the app's own commands and trip the limiter.
- Chunk writes are sequential per file: a chunk at any offset other than the acknowledged one is a 409 carrying `received`, so a retry resumes instead of corrupting the file.
- The upload state reaches the HTTP layer through `Deps.transfers`, a trait object (`TransferHost`) for the authorized-root check and change notification, never an `AppHandle` field (the Windows test binary cannot link one).

## Tried and ruled out
- Writing chunks straight into the destination: a failed upload leaves a half folder, a name clash silently overwrites, and SSH workspaces would need their own copy path.
- Letting chunk requests go through `/api/app/invoke` as raw bodies: invoke is capped at 1 MiB, is JSON-shaped, and counts against the command limiter.

## Watch out
- Staging needs the upload's size free on the cache disk; `begin` refuses with 507 when the total plus 64 MiB does not fit.
- The staging folder is removed on finish, abort, session end and listener stop, and a 60 s sweeper removes anything idle for 30 minutes. A page reload leaves the host to the sweeper.
- `finish` re-authorizes the destination: the root may have been revoked between begin and finish.

In the code: src-tauri/src/modules/web_remote/app/upload.rs, app/transfers.rs, src-tauri/src/modules/fs/upload_path.rs, src/modules/web-remote/transfers/upload.ts
