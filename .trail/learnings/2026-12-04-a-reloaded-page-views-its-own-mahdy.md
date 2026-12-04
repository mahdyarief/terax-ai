---
title: A reloaded page views its own shells again because the store still names it as their view
author: Mahdy
date: 2026-12-04
branch: dydev
cost: { minutes: 155, tokens: 442487 }
id: l-eacab02c
scope: repo
status: active
replaces: l-2261f2e2
src: agent
touches:
  - "src/modules/spaces/lib/useSpacesBoot.ts#restoreHostedTabs"
  - src-tauri/src/modules/web_remote/app/sessions.rs
---

## Decided
- A reload keeps the relay's label, and the store still names that label as its spaces' view. Boot (`restoreHostedTabs`) rebuilds those spaces' tabs and each pane calls `pty_view`, which returns the history; nothing is taken back and nothing is parked.

## Tried and ruled out
- Parking the relay's PTYs until a handoff committed: deleted, see the learning "A window only views shells: closing or reloading it drops the view, the shells run on, and the store says where each space shows".

In the code: `restoreHostedTabs` in `src/modules/spaces/lib/useSpacesBoot.ts`; test `a_reloaded_page_views_the_spaces_it_had`.
