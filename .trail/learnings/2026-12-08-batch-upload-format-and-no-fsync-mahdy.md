---
title: Batch upload format and no fsync in the batch path
author: Mahdy
date: 2026-12-08
branch: dydev
id: l-b7a3c4d9
scope: repo
status: active
src: agent
touches:
  - src-tauri/src/modules/web_remote/app/upload.rs
  - src/modules/web-remote/transfers/upload.ts
  - src/modules/web-remote/transfers/upload.test.ts
---

## Decided
- The batch request body is the raw concatenation of the listed files' bytes in index order; the file sizes come from the `begin` manifest, and no framing or client-sent sizes exist.
- There is no fsync in the batch path: `finish` imports the staged files by copying them out (`import_item` -> `copy_recursive`), so syncing the staged files would not protect the imported files, and a host crash loses the upload anyway.

## Tried and ruled out
- Framing the batch body (per-file byte counts or offsets): rejected, the manifest is only the indices and the server already knows each file's declared size, so the sum of declared sizes must equal the body length.
- fsync per batch-written file (the earlier choice, reversed): rejected, `finish` copies the staged files out, so staging fsync does not protect the imported files, and a host crash loses the upload anyway.

## Watch out
- The batch write path cuts each file back to offset 0 before writing it, and a retried batch after success rewrites nothing.
- A batch 409 that makes no progress makes the client back off (`RETRY_DELAYS_MS`) before resending, and it gives up after a bounded number of stalled tries.
- A 500 with a partial `files` list is applied (acknowledged) before the client throws "The batch failed partway (500)."
- A failed batch response body is read once (text, then JSON.parse), so a plain-text error (413) keeps its message.

In the code: `write_batch` in `src-tauri/src/modules/web_remote/app/upload.rs`; `sendBatch` in `src/modules/web-remote/transfers/upload.ts`.
