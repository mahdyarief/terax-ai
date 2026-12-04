---
title: A closing space window only drops its views in the Destroyed hook; its spaces go back to main
author: Mahdy
date: 2026-12-04
branch: dydev
cost: { minutes: 155, tokens: 442487 }
id: l-10e564d4
scope: repo
status: active
replaces: l-cf9788
src: agent
touches:
  - src-tauri/src/lib.rs
---

## Decided
- The Destroyed hook in `lib.rs` runs `destroy_webview` (views dropped, PTYs kept) and `reset_views_of(label)`, so the window's spaces show in main again and main views their running shells. When main closes or the session ends it runs `cleanup_webview(AppShutdown)` instead, which closes every shell. A relay's label is left to its session, since a reload rebuilds the relay under the same label.

## Tried and ruled out
- Rescuing the closing window's shells into main: deleted, see the learning "A window only views shells: closing or reloading it drops the view, the shells run on, and the store says where each space shows".

In the code: the `WindowEvent::Destroyed` hook and `is_remote_relay_label` in `src-tauri/src/lib.rs`.
