---
title: "Web-app transfers are tied to the device, not to the page session"
author: Mahdy
date: 2026-11-29
branch: dydev
cost: { minutes: 20, tokens: 54714 }
id: l-50aee054
scope: repo
status: active
src: agent
touches:
  - src-tauri/src/modules/web_remote/app/download.rs
  - src-tauri/src/modules/web_remote/app/transfers.rs
  - src-tauri/src/modules/web_remote/app/upload.rs
  - src-tauri/src/modules/web_remote/mod.rs
  - docs/superpowers/plans/2026-11-29-web-app-transfers/plan.md
  - src-tauri/src/modules/web_remote/app/sessions.rs
---

## Decided
- A device has exactly one /app session: a second tab or a reload replaces the old one. Uploads and download tokens therefore must not depend on the page session. Otherwise opening another tab cancels a running upload at the next sweep, and a download the browser already started can't resume. The user agreed to this on 2026-11-29.
- What guards a transfer: the binding to its device, the `app` grant checked on every request, the sweeper aborting uploads of a device that lost the grant, and the 30-minute idle timeout. Upload begin still requires a live session.
- A file token's first GET extends it to one hour, counted from that GET with no sliding window, so the browser's own resume works. Zip tokens stay single-use.
## Tried and ruled out
- Binding to the session for extra safety: verified live that it broke uploads and resumes as soon as a second tab opened, and it added nothing the device and grant checks don't already cover.
## Watch out
- Unit tests that only use one session never hit this. The test `a_download_survives_a_second_tab_replacing_the_page_session` replaces the session on purpose.
In the code: src-tauri/src/modules/web_remote/app/upload.rs (UploadState::sweep), src-tauri/src/modules/web_remote/app/download.rs (handle_get, DownloadGrants::claim, DOWNLOAD_RESUME_WINDOW), src-tauri/src/modules/web_remote/app/transfers.rs (spawn_sweeper), src-tauri/src/modules/web_remote/app/sessions.rs (create_or_reuse)
