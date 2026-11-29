---
title: A destroyed relay window must spare the terminals it detached for main
author: Mahdy
date: 2026-11-29
branch: dydev
cost: { tokens: 4000 }
id: l-205cb390
scope: repo
status: active
src: agent
touches:
  - src-tauri/src/modules/pty/mod.rs
  - src-tauri/src/modules/pty/handoff.rs
---

## Decided
`cleanup_webview` on WindowDestroyed spares a session in `Preparing`, and now also one in `Detached` whose `handoff_to()` is a different label. A relay rescue detaches terminals for `main`; the relay's own window is destroyed moments later, so without this the destroy reaped every rescued shell and `main`'s `pty_attach` found nothing. A desktop window's own close still kills its terminals, and AppShutdown still kills everything.

## Tried and ruled out
Sparing every `Detached` session regardless of reason: an app shutdown would then leak PTYs, and a window detaching a terminal for itself would survive its own destroy. Comparing the handoff source instead of the target: at Detach the host is still the source, so the target is the only field that says who the terminal is waiting for.

## Watch out
The attachment still reports the relay as host while Detached. Do not filter by `host()` when deciding whether a destroy may reap it; read `handoff_to()`. The existing tests `destroying_a_webview_closes_exactly_its_terminals` and the hub's `removing_a_webview_forgets_its_ptys_and_streams` must keep passing.

In the code: src-tauri/src/modules/pty/mod.rs `spares_destroyed_window`/`cleanup_webview`; src-tauri/src/modules/pty/handoff.rs `Frozen`; src-tauri/src/modules/pty/mod.rs `rescue_prepare`.
