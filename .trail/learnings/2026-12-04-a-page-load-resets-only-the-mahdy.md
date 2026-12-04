---
title: "A page load resets only the hub stream; it never closes a terminal's reader or drops its hub entry"
author: Mahdy
date: 2026-12-04
branch: dydev
cost: { minutes: 155, tokens: 442487 }
id: l-6cb72fee
scope: repo
status: active
replaces: l-5e0a81d7
src: agent
touches:
  - "src-tauri/src/modules/pty/mod.rs#cleanup_webview"
---

## Decided
- `cleanup_webview(Navigation)` sends only the hub `ResetWebview`. Closing a session's output queue would end its Unix reader thread for good, and the shell would run commands while showing nothing.
- `cleanup_webview(WindowDestroyed)` sends `RemoveWebview` and keeps the window's PTYs, so the next `pty_view` has a hub entry to rebind.

## Tried and ruled out
- Keeping the reader only for a terminal taken back by a handoff: every terminal now keeps it, see the learning "A window only views shells: closing or reloading it drops the view, the shells run on, and the store says where each space shows".

In the code: `cleanup_webview` in `src-tauri/src/modules/pty/mod.rs`; test `destroying_a_webview_only_drops_its_views`.
