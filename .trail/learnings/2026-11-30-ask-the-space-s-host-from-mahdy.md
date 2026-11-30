---
title: "Ask the space's host from disk, and main answers a reclaim only for a space it holds"
author: Mahdy
date: 2026-11-30
branch: dydev
cost: { minutes: 15, tokens: 21663 }
id: l-96794c35
scope: repo
status: active
src: agent
touches:
  - src/app/App.tsx
  - src/modules/spaces/lib/crossWindowSync.ts
  - src/modules/spaces/lib/crossWindowSync.test.ts
---

## Decided
- "Bring back to this window" reads the space's host from the registry on disk before sending the reclaim request, not from the window's in-memory registry. A source persists the new host before it broadcasts, so disk is the freshest; memory went stale after a rescue or another device's move.
- Main answers a reclaim request only for a space it holds: main is its host (or it has none, the legacy default), or main still shows its tabs.

## Tried and ruled out
- Main answering every request, which it did so space windows of old builds could reach it. With two browsers, a request sent to stale `main` made main hand over zero tabs, logged `handoff rollback ... by=main pty_ids=[]`, and the asking page showed "The move was rolled back".

In the code: `answersReclaim` and `reclaimHost` in `src/modules/spaces/lib/crossWindowSync.ts`; `handleBringSpaceToWindow` and the SPACE_RECLAIM_REQUEST_EVENT listener in `src/app/App.tsx`.
