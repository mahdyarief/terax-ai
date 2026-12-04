---
title: A window only views shells; closing or reloading it drops the view and the shells run on
author: Dy
date: 2026-12-04
branch: dydev
scope: repo
status: active
src: agent
touches:
  - "src-tauri/src/modules/pty/mod.rs#cleanup_webview"
  - src-tauri/src/modules/pty/view.rs
  - "src-tauri/src/modules/spaces/mod.rs#spaces_set_view"
  - "src-tauri/src/modules/web_remote/app/sessions.rs#retire_labels"
  - src-tauri/src/lib.rs
  - src/modules/spaces/lib/spaceSync.ts
  - src/modules/spaces/lib/useSpacesBoot.ts
---

## Decided
- Shells belong to the Terax process. A window, space window or browser page only views them: `pty_view` hands over the lease (token + epoch) and returns the history to rebuild from; the old view's writes, resizes and closes are refused after that.
- Where a space shows is the store's `view` field (also written as `hostWindowLabel`). Only `spaces_set_view` changes it, so a move is that one call. Windows follow the store: they show arriving spaces from the stored layout and drop leaving ones without closing shells.
- A window going away drops only its views: its PTYs stay registered in the hub and its spaces go back to main. A browser relay's spaces go back only when its session retires, since a reload rebuilds the relay under the same label. At load every view goes back to main.
- Only quitting ends shells (closing main, or `RunEvent::Exit`), plus a revoked device on a headless host (`close_shells_of`).
- A tab moved into a space another window shows is a `moveToSpace` store op; the source releases its view and keeps the shell.

## Tried and ruled out
- Moving shells with a handoff (prepare/detach/attach/commit/rollback), rescuing a closing window's shells into main, and parking a reloading page's shells. Each fix added a race (a reload mid-move, a close mid-rescue, a park taken after its page was gone). A view change cannot half-happen, so all of it was deleted.

## Watch out
- A page load must never close a session's output queue: on Unix that ends the reader thread for good, and the shell runs commands while showing nothing. Navigation only resets the hub stream.
- `RemoveWebview` must keep the window's PTYs, or the next view has no hub entry to rebind.
- Git views are `local` in the store, so they stay in their window when a space moves.
- `pty_view` is exempt from the per-device invoke budget: a reloaded page views one shell per pane at boot.
- Main no longer runs `pty_close_all` at boot, so shells no stored layout names run until quit.

In the code: `cleanup_webview`, `close_shells_of`, `close_every_shell` and `view_ptys` in `src-tauri/src/modules/pty/mod.rs`; `view.rs`; `spaces_set_view`, `reset_views_of` and `reset_all_views` in `src-tauri/src/modules/spaces/mod.rs`; `retire_labels` in `web_remote/app/sessions.rs`; `SpaceSync.follow` and `moveTab` in `src/modules/spaces/lib/spaceSync.ts`; `restoreHostedTabs` in `useSpacesBoot.ts`.
