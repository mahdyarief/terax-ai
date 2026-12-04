---
title: Every destroyed window keeps its terminals; only quitting closes them
author: Mahdy
date: 2026-12-04
branch: dydev
cost: { minutes: 155, tokens: 442487 }
id: l-6b48774f
scope: repo
status: active
replaces: l-205cb390
src: agent
touches:
  - "src-tauri/src/modules/pty/mod.rs#cleanup_webview"
  - src-tauri/src/lib.rs
---

## Decided
- `cleanup_webview(WindowDestroyed)` only sends the hub `RemoveWebview`; it closes no PTY, for relays and space windows alike. Nothing has to be spared because nothing is closed.
- `AppShutdown` (closing main, or the session ending) is the one window cleanup that also closes shells, through `close_shells_of`.

## Tried and ruled out
- Sparing only the terminals a relay had detached for main: deleted with the handoff, see the learning "A window only views shells: closing or reloading it drops the view, the shells run on, and the store says where each space shows".

In the code: `cleanup_webview` and `close_shells_of` in `src-tauri/src/modules/pty/mod.rs`; the Destroyed hook in `src-tauri/src/lib.rs`.
