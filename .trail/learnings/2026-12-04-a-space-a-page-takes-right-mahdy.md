---
title: "A space a page takes right after boot is rendered by the sync's first follow, never left as a dead tab"
author: Mahdy
date: 2026-12-04
branch: dydev
cost: { minutes: 35, tokens: 207576 }
id: l-b46d3d4a
scope: repo
status: active
replaces: l-bf1c696c
src: agent
touches:
  - "src/modules/spaces/lib/spaceSync.ts#start"
---

## Decided
- No rescue lands later. A new page's take can arrive before `SpaceSync.start` has finished; `start` counts as shown only the spaces boot gave a tab, so the first `follow` renders the taken ones from the store.

## Tried and ruled out
- Planning the page's spaces once at boot and letting a rescue fill them later: deleted, see the learning "A window only views shells: closing or reloading it drops the view, the shells run on, and the store says where each space shows".

In the code: `start` and `follow` in `src/modules/spaces/lib/spaceSync.ts`; test `a_space_taken_before_the_sync_starts_is_rendered_from_the_store`.
