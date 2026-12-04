---
title: "A headless host keeps a closed page's shells running in main, and a revoke closes them"
author: Mahdy
date: 2026-12-04
branch: dydev
cost: { minutes: 155, tokens: 442487 }
id: l-49193cc0
scope: repo
status: active
replaces: l-f64fdd23
src: agent
touches:
  - "src-tauri/src/modules/web_remote/app/sessions.rs#retire_labels"
---

## Decided
- Nothing is parked. A closed page's relay retires after the grace period and its spaces go back to main with their shells running. A revoke on a headless host closes that relay's shells (`retire_labels` with discard calls `close_shells` before `release_relay`), so a revoked device leaves nothing behind.

## Tried and ruled out
- Parking a relay's shells for its device, then discarding the park on revoke: deleted, see the learning "A window only views shells: closing or reloading it drops the view, the shells run on, and the store says where each space shows".

In the code: `retire_labels` and the `RelayHost` trait in `src-tauri/src/modules/web_remote/app/sessions.rs`.
