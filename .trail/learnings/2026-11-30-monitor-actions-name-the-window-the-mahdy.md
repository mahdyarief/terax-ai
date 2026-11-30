---
title: Monitor actions name the window; the monitor keys selection on the space
author: Mahdy
date: 2026-11-30
branch: dydev
cost: { minutes: 139, tokens: 875148 }
id: l-6ee633e1
scope: repo
status: active
src: agent
touches:
  - "src-tauri/src/modules/web_remote/server.rs#tab_in"
  - src-tauri/src/modules/web_remote/tabs.rs
  - src/web/RemoteApp.tsx
  - src/web/RemoteApp.test.ts
  - docs/remote-serve.md
---

Tab ids are **per window**: every window's tab state starts counting at 3. So `POST /api/tabs` `{action:"close"}` carries `window`, and `TabRegistry::tab_in(window, tab_id)` (`src-tauri/src/modules/web_remote/tabs.rs`) looks only in that window; an unknown window or tab is a 404 instead of the first window that happens to have that id (`server.rs`, test `a_close_names_its_window_and_never_reaches_another`). Any new monitor action must name the window it saw.

The monitor keeps its selection with `tabKey`: `${spaceId}:${id}`, or `${window}:${id}` for a tab without a space. `pickCurrent` keeps the tab when App -> Monitor, Bring back or a rescue changes its window, and falls back inside the same space when its id changed too; the key is stored in `localStorage` (`terax.monitor.selection`) so a reload returns to it. `groupBySpace` sorts groups with a waiting agent first, `attentionCount`/`newlyWaiting` drive the dot, pill and `(N) Terax` title, and `filterGroups` filters title, space and folder. All of these are pure and tested in `src/web/RemoteApp.test.ts`, so they move over unchanged when the frontend follows upstream's Solid migration; keep the JSX thin and put behaviour there.

A tab whose agent is `working` or `attention` asks before closing (`needsCloseConfirm`, inline Close?/Close/Cancel in its row). Notifications need a secure context: over plain HTTP on a Tailscale address there is no `Notification` API, so the drawer shows the "Turn on HTTPS in Settings → Remote" hint instead of the toggle.
