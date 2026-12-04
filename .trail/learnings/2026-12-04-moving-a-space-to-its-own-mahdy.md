---
title: Moving a space to its own window is a view change; the shells are never handed over or closed
author: Mahdy
date: 2026-12-04
branch: dydev
cost: { minutes: 155, tokens: 442487 }
id: l-539f45a9
scope: repo
status: active
replaces: l-7fcb2089
src: agent
touches:
  - "src-tauri/src/modules/spaces/mod.rs#spaces_set_view"
  - src/modules/spaces/lib/useSpaces.ts
---

## Decided
- Opening a space in its own window calls `assignSpaceToWindow(id, view)`, which runs `spaces_set_view`. The old window's `follow` drops the space without closing anything; the new window shows it from the store and each pane's `pty_view` takes the lease. Ownership of the PTY never moves: the process owns every shell.
- If the new window never appears, `spaces_set_view` sets the view back to main after 5 s.

## Tried and ruled out
- Handing PTY ownership to the move: deleted, see the learning "A window only views shells: closing or reloading it drops the view, the shells run on, and the store says where each space shows".

In the code: `spaces_set_view` in `src-tauri/src/modules/spaces/mod.rs`; `assignSpaceToWindow` in `src/modules/spaces/lib/useSpaces.ts`.
