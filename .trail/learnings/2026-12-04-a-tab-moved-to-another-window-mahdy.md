---
title: "A tab moved to another window's space is one moveToSpace store op; no handoff id exists"
author: Mahdy
date: 2026-12-04
branch: dydev
cost: { minutes: 155, tokens: 442487 }
id: l-c67b79ae
scope: repo
status: active
replaces: l-030c99cf
src: agent
touches:
  - "src/modules/spaces/lib/spaceSync.ts#moveTab"
  - src/app/App.tsx
---

## Decided
- Moving a terminal tab into a space another window shows is `SpaceSync.moveTab`: a `moveToSpace` op on the spaces store. The source window releases the tab's views (`releaseLeafIds` then `detachSessionView`) and keeps the shell; the target window follows the store and its pane takes the lease with `pty_view`.
- There is no handoff id, commit or rollback to get wrong, so the integer-id and may-commit rules are gone.

## Tried and ruled out
- The handoff with its id and commit step: deleted, see the learning "A window only views shells: closing or reloading it drops the view, the shells run on, and the store says where each space shows".

In the code: `moveTab` and `send` in `src/modules/spaces/lib/spaceSync.ts`; `handleMoveTab` in `src/app/App.tsx`.
