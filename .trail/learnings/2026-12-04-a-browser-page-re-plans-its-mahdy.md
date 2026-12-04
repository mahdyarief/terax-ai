---
title: "A browser page re-plans its spaces on every registry change, takes each of main's spaces once, and the take is a view change"
author: Mahdy
date: 2026-12-04
branch: dydev
cost: { minutes: 110, tokens: 308560 }
id: l-2a509d17
scope: repo
status: active
replaces: l-ed27aa35
src: agent
touches:
  - "src/modules/spaces/lib/remoteSpaces.ts#createRemoteSpacesPlanner"
---

## Decided
- `createRemoteSpacesPlanner` is asked again on every registry change and asks for each space once until it arrives. On a headless host a page that shows no space takes main's (`kind: "take"`), each through `handleBringSpaceToWindow`, which is `spaces_set_view`. A reloaded page takes nothing back by itself: the store still names it.

## Tried and ruled out
- A take carried by a handoff with a `returnTo`: deleted, see the learning "A window only views shells: closing or reloading it drops the view, the shells run on, and the store says where each space shows".

In the code: `createRemoteSpacesPlanner` in `src/modules/spaces/lib/remoteSpaces.ts`; test `a_reloaded_page_takes_nothing_back_by_itself`.
