---
title: A closing space window rescues its shells in the Destroyed hook, not on CloseRequested
author: Dy
date: 2026-12-03
branch: dydev
scope: repo
status: active
src: agent
touches:
  - src-tauri/src/lib.rs
  - src-tauri/src/modules/web_remote/app/sessions.rs
  - src-tauri/src/modules/pty/mod.rs
  - src/app/App.tsx
  - src/modules/spaces/lib/crossWindowSync.ts
  - README.md
---

## Decided
A desktop `space-*` window that is destroyed freezes its live PTYs for `main`
(the same `rescue_prepare` a relay uses) before `cleanup_webview` runs, emits
`spaces:rescue`, and `main` adopts and commits them. The `spaces:host-changed`
event for `window-closed` now carries `rescued: true`, so main skips the on-disk
layout restore for that space.

The rescue runs from the `Destroyed` hook in `lib.rs`, not from
`CloseRequested`, because every window's close goes through `useAppCloseGuard`:
the JS guard calls `preventDefault` and can cancel a close (busy terminal, dirty
editor). Rescuing on the first CloseRequested would move the space before the
user said yes.

A rescue nobody adopts within `RESCUE_TIMEOUT` kills its frozen shells
(`close_frozen`), and Rust emits `spaces:rescue-failed` so main restores the
layout the window last saved. Rolling them back is wrong here: the window is
already gone, so a rollback would leave invisible shells nobody reaps.

Main's `window-closed` restore is now a fallback and never runs for a space it
already shows.

## Tried and ruled out
- Rescuing on `CloseRequested` in `lib.rs` and closing the window there: it
  fires before the JS guard decides, so a cancelled close would leave the space
  in main.
- Letting the dying window hand the space over with the live `handOffSpace`
  path: it ships tabs in events and needs the source's JS alive through the
  commit, which a closing window cannot promise.

## Watch out
- The `Destroyed` hook must keep the order: rescue, then `destroy_webview`, then
  the `spaces:host-changed` emit. Reversing it reaps the frozen shells before
  `spares_destroyed_window` sees the rescue id.
- App quit sets `SESSION_ENDING` before destroying the space windows; without it
  a quit would rescue into a main window that is already going away.

In the code: `src-tauri/src/lib.rs` (Destroyed hook, `SESSION_ENDING`),
`src-tauri/src/modules/web_remote/app/sessions.rs` (`rescue_closing_window`),
`src-tauri/src/modules/pty/mod.rs` (`close_frozen`), `src/app/App.tsx`
(`restoreClosedSpace`, `spaces:rescue-failed`).
