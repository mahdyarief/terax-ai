---
title: A window shows an arriving space from the store only if it has no tab of that space yet
author: Mahdy
date: 2026-12-04
branch: dydev
cost: { minutes: 35, tokens: 207576 }
id: l-692991a1
scope: repo
status: active
replaces: l-73dedb6c
src: agent
touches:
  - "src/modules/spaces/lib/spaceSync.ts#follow"
---

## Decided
- There is no rescue. `SpaceSync.follow` shows an arriving space from the stored layout, and skips it when the window already has a tab of that space, so a space is never rendered twice.

## Tried and ruled out
- Rescuing a closing window's tabs into main: deleted, see the learning "A window only views shells: closing or reloading it drops the view, the shells run on, and the store says where each space shows".

In the code: `follow` in `src/modules/spaces/lib/spaceSync.ts`; test `a_space_is_rendered_once_from_the_store` in `useSpacesBoot.test.ts`.
