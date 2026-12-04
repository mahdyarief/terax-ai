---
title: "A window only views shells: closing or reloading it drops the view, the shells run on, and the store says where each space shows"
author: Mahdy
date: 2026-12-04
branch: dydev
cost: { minutes: 153, tokens: 442391 }
id: l-21baf404
scope: repo
status: active
replaces: l-3aa7eb
src: agent
touches:
  - "src-tauri/src/modules/pty/mod.rs#cleanup_webview"
  - src-tauri/src/modules/pty/view.rs
  - "src-tauri/src/modules/spaces/mod.rs#spaces_set_view"
  - "src-tauri/src/modules/web_remote/app/sessions.rs#retire_labels"
  - src-tauri/src/lib.rs
  - src/modules/spaces/lib/spaceSync.ts
  - src/modules/spaces/lib/useSpacesBoot.ts
  - "src/modules/tabs/lib/useTabs.ts#attachTabsBySpace"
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
- A space can become this window's before `SpaceSync.start` has finished (a new browser page takes main's spaces right after boot). `start` counts as shown only the spaces boot gave a tab; the first `follow` renders the rest, or the page shows the space with no tab until a reload.
- A space's tabs arrive after `setActive` has already run. `attachTabsBySpace` lets the tab asked for (`showSpace` asks only for the active space) win over the tab that has the focus, or the header names one space while the terminal shown, and the keys typed, belong to another. A move then looked like an empty prompt where the replayed output should be: it was the page's own fresh shell.

In the code: `cleanup_webview`, `close_shells_of`, `close_every_shell` and `view_ptys` in `src-tauri/src/modules/pty/mod.rs`; `view.rs`; `spaces_set_view`, `reset_views_of` and `reset_all_views` in `src-tauri/src/modules/spaces/mod.rs`; `retire_labels` in `web_remote/app/sessions.rs`; `SpaceSync.start`, `follow` and `moveTab` in `src/modules/spaces/lib/spaceSync.ts`; `restoreHostedTabs` in `useSpacesBoot.ts`; `attachTabsBySpace` in `src/modules/tabs/lib/useTabs.ts`.
