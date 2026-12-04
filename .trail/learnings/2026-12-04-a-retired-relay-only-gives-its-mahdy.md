---
title: "A retired relay only gives its spaces' views back to main, which views the shells itself"
author: Mahdy
date: 2026-12-04
branch: dydev
cost: { minutes: 155, tokens: 442487 }
id: l-1bb222dd
scope: repo
status: active
replaces: l-d6ec166e
src: agent
touches:
  - "src-tauri/src/modules/web_remote/app/sessions.rs#retire_labels"
  - "src-tauri/src/modules/spaces/mod.rs#reset_views_of"
---

## Decided
- When a browser relay retires, the server calls `release_relay`, which runs `SpacesStore::reset_views_of(label)`: its spaces' view goes back to main. Main follows the store and its panes `pty_view` the running shells. No commit step, nothing for main to accept.

## Tried and ruled out
- The server rescuing a relay's shells and main committing the handoff: deleted, see the learning "A window only views shells: closing or reloading it drops the view, the shells run on, and the store says where each space shows".

In the code: `retire_label`/`retire_labels` in `src-tauri/src/modules/web_remote/app/sessions.rs`; `reset_views_of` in `src-tauri/src/modules/spaces/mod.rs`.
