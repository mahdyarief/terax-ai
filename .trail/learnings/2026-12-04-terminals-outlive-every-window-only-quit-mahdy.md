---
title: "Terminals outlive every window; only quit, closing main or a revoked headless device closes them"
author: Mahdy
date: 2026-12-04
branch: dydev
cost: { minutes: 155, tokens: 442487 }
id: l-75c10afe
scope: repo
status: active
replaces: l-abecc731
src: agent
touches:
  - "src-tauri/src/modules/pty/mod.rs#close_every_shell"
  - "src-tauri/src/modules/web_remote/app/sessions.rs#retire_labels"
---

## Decided
- A window closing never closes its terminals. Shells end only when Terax quits (`RunEvent::Exit` runs `close_every_shell`), when main closes (`AppShutdown`), or when a revoked device's relay retires on a headless host (`retire_labels` with discard closes its shells first).

## Tried and ruled out
- Detached terminals kept alive only by a rescue: deleted, see the learning "A window only views shells: closing or reloading it drops the view, the shells run on, and the store says where each space shows".

In the code: `close_every_shell` and `close_shells_of` in `src-tauri/src/modules/pty/mod.rs`; `retire_labels` in `src-tauri/src/modules/web_remote/app/sessions.rs`.
