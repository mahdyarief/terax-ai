---
title: A rescue must never load saved tabs for a space whose tabs are already live in main
author: Mahdy
date: 2026-11-29
branch: dydev
cost: { minutes: 39, tokens: 733061 }
id: l-73dedb6c
scope: repo
status: active
src: agent
touches:
  - src-tauri/src/modules/pty/mod.rs
  - src-tauri/src/modules/web_remote/app/sessions.rs
  - src/app/App.tsx
  - src/modules/spaces/lib/rescue.test.ts
  - src/modules/spaces/lib/rescue.ts
  - src/modules/spaces/lib/serialize.test.ts
  - src/modules/spaces/lib/serialize.ts
  - docs/superpowers/plans/2026-11-29-app-monitor-sync/phase-2-fixes.md
  - src-tauri/src/modules/pty/session.rs
  - src-tauri/src/modules/pty/handoff.rs
---

## Decided
- A rescue that finds a space hosted (on disk) by the dying relay, while main
  already shows tabs of that space, takes the space over without loading its
  saved tabs. Its frozen shells, if any, come back as orphans.
- When a live handoff fails and the source restores its tabs, the source
  assigns the space back to itself in the registry.
- Saved leaves record the PTY id from the handoff attachment when the
  terminal has not started a session yet.

## Tried and ruled out
- Trusting the registry's host: a page that is closed mid-handoff (before it
  ACKs) may already have saved itself as host. The source rolls back and keeps
  the live tabs, but the registry still names the dead page. When that page's
  relay is rescued, main loaded the saved layout again and the tabs doubled
  (seen on aspirexc: 3 tabs became 6, then 12, then 30).
- Relying only on `ptyIdForLeaf` for persistence: it reads the started ghostty
  session, which needs the terminal mounted and WASM and fonts loaded. A tab
  adopted in a handoff but never shown had no saved ptyId, so a rescue
  matched nothing, spawned a fresh shell per leaf and turned every real shell
  into a "Recovered terminal".

## Watch out
- Every tab duplication seen so far came from two windows each believing they
  own a space. When changing handoff or rescue code, check who writes
  `hostWindowLabel` on every failure path, not only on success.
- The frontend never logged to Terax.log before; the rescue now does through
  `@tauri-apps/plugin-log` (main only). Use those lines and the server's
  `rescue done` line as evidence.

In the code: src/modules/spaces/lib/rescue.ts (planRescue liveSpaceIds),
src/app/App.tsx (handOffSpace failure path, SPACE_RESCUE_EVENT listener),
src/modules/spaces/lib/serialize.ts (serializeNode ptyId fallback).
