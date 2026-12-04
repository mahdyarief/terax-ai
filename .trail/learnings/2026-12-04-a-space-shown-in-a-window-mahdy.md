---
title: "A space shown in a window adopts its env before its tabs are hydrated, and SpaceSync is the one owner of showing it"
author: Mahdy
date: 2026-12-04
branch: dydev
cost: { minutes: 154, tokens: 442487 }
id: l-c026e794
scope: repo
status: active
replaces: l-2f62f509
src: agent
touches:
  - "src/app/App.tsx#showSpace"
  - src/modules/spaces/lib/spaceSync.ts
---

## Decided
- There is no handoff any more. A space arriving in a window is shown by `SpaceSync.follow` from the stored layout, and `showSpace` in `App.tsx` awaits `adoptWorkspaceEnv(meta.env)` before `hydrateTabs`, so a WSL or SSH space's panes do not spawn in the local env.
- One owner: boot shows the spaces it finds (`restoreHostedTabs`), and every later arrival goes through `follow`; nothing else restores tabs for a space.

## Tried and ruled out
- A handoff that carried tabs and PTYs between windows: deleted with the view model, see the learning "A window only views shells: closing or reloading it drops the view, the shells run on, and the store says where each space shows".

In the code: `showSpace` in `src/app/App.tsx`; `SpaceSync.follow` in `src/modules/spaces/lib/spaceSync.ts`.
