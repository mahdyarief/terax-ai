---
title: "The monitor reads the store, and the process performs its tab actions"
author: Mahdy
date: 2026-12-03
branch: dydev
cost: { minutes: 68, tokens: 146998 }
id: l-87be3659
scope: repo
status: active
src: agent
touches:
  - docs/contributing/dy-features.md
  - docs/superpowers/plans/2026-11-30-follow-upstream-solid-migration/plan.md
  - docs/superpowers/plans/2026-12-03-independent-terminals/plan.md
  - src-tauri/src/lib.rs
  - src-tauri/src/modules/mod.rs
  - src-tauri/src/modules/spaces/mod.rs
  - src/app/App.tsx
  - src/modules/spaces/lib/crossWindowSync.ts
  - src/modules/spaces/lib/store.test.ts
  - src/modules/spaces/lib/store.ts
---

## Decided

- The monitor's list is rebuilt from `terax-spaces.json` plus the live PTY
  sessions (`web_remote/snapshot.rs`, `refresh_tabs`), on every store write and
  on a 120 ms-coalesced watch of PTY facts. Nothing is published per window any
  more: `publishTabs.ts`, `tabPayload.ts`, `remote_publish_tabs` and its policy
  entry are gone.
- A shell's title, cwd and agent come from the reader thread (`pty/facts.rs`):
  OSC 0/2, OSC 7 and the same transitions the frontend already got.
- Tab ids are process-wide by block reservation, not by per-tab assignment in
  the store: each window reserves 4096 ids once at boot (`spaces_reserve_ids`),
  the process mints its own at `1 << 24` (`next_tab_id`), so no two views can
  collide and ids are never reused. Layouts saved before ids existed get one at
  load (`assign_missing_tab_ids`), and the window that shows the space replaces
  them with its own on its next save.
- The monitor's close/new run in the process (`TabEvents::open/close`): close
  drops the tab from the store and closes its PTYs (`pty::close_from_view`), so
  it works with no window at all; new mints the id, writes the tab and asks the
  window that shows the space to render it under that id.
- `forget_window` now rebuilds the list instead of deleting a window's tabs: a
  window going away no longer means its tabs are gone.

## Tried and ruled out

- Letting the monitor add a tab the window does not know about: the window
  overwrites the store on its next save and no window shows the tab. Refused
  with 404 when no live window shows the space, which is also why a
  relay-hosted (`/app` page) space refuses until Phase 3's view attach.
- Publishing per window and merging in the registry: the model 2b deletes, and
  a space no window shows cannot report at all.

## Watch out

- A stored `ptyId` with no live session is listed as no pane (exited shell);
  `/api/pty/<id>/stream` 404s for it.
- Tab ids from a pre-2b file are replaced by the window's own ids within a save
  or two; the monitor follows because it re-reads the store.
- The `/app` page still flips `hostWindowLabel` through relay reclaim and can
  roll a handoff back (`handoff rollback … by=main` in the log). Pre-existing
  seam, Phase 3 removes it; it makes the label flaky in a live check, not the
  tab list.

In the code: `src-tauri/src/modules/web_remote/snapshot.rs`,
`src-tauri/src/modules/spaces/mod.rs` (`next_tab_id`, `remove_tab`,
`add_terminal_tab`, `assign_missing_tab_ids`), `src-tauri/src/modules/pty/facts.rs`,
`src-tauri/src/modules/web_remote/server.rs` (`AppTabEvents`),
`src/modules/web-remote/remoteTabActions.ts`.
