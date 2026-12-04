---
title: Bringing a space here is one spaces_set_view call; no window answers a reclaim
author: Mahdy
date: 2026-12-04
branch: dydev
cost: { minutes: 155, tokens: 442487 }
id: l-abafb82b
scope: repo
status: active
replaces: l-96794c35
src: agent
touches:
  - "src/app/App.tsx#handleBringSpaceToWindow"
  - "src/modules/spaces/lib/crossWindowSync.ts#reclaimHost"
---

## Decided
- `handleBringSpaceToWindow` checks `reclaimHost` (the space shows in another window) and calls `assignSpaceToWindow(id, windowLabel)`, which runs `spaces_set_view`. The store is the one answer for where a space shows; no window is asked and none has to answer.

## Tried and ruled out
- Asking the host from disk and having main answer a reclaim: deleted, see the learning "A window only views shells: closing or reloading it drops the view, the shells run on, and the store says where each space shows".

In the code: `handleBringSpaceToWindow` in `src/app/App.tsx`; `reclaimHost` in `src/modules/spaces/lib/crossWindowSync.ts`.
