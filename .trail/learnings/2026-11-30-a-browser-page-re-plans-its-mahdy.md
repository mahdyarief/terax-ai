---
title: A browser page re-plans its spaces on every change but asks for each one once
author: Mahdy
date: 2026-11-30
branch: dydev
cost: { minutes: 8, tokens: 45551 }
id: l-ed27aa35
scope: repo
status: active
replaces: l-bf1c696c
src: agent
touches:
  - src/modules/spaces/lib/remoteSpaces.ts
  - src/modules/spaces/lib/remoteSpaces.test.ts
  - src/app/App.tsx
---

## Decided
- A browser page re-plans its spaces whenever the registry changes (a rescue lands after boot), but asks for each space once, until that space arrives here. A request that fails is not retried by the page itself; "Bring back to this window" asks by hand.
- A space parked in main for another device (`returnTo` names that device) is never taken automatically, even on a headless host.
- When another browser takes a space this page showed, this page shows a persistent "open on another device" toast with Open here, instead of taking it back.

## Tried and ruled out
- Forgetting a request as soon as the space had no `returnTo` for this device. A headless main's spaces never have one, so every rollback (which rewrites the registry) asked again: the live log showed dozens of `handoff rollback ... by=main pty_ids=[]` a second, and with two devices open each one rolled back the other's move ("The move was rolled back").

## Watch out
- A rescued space whose one automatic reclaim failed stays where it is until the user brings it back.

In the code: `createRemoteSpacesPlanner` and `freeInMain` in `src/modules/spaces/lib/remoteSpaces.ts`; the reclaim request listener in `src/app/App.tsx` (toast id `space-elsewhere-<id>`); test "does not ask again after a move from a headless main rolled back".
