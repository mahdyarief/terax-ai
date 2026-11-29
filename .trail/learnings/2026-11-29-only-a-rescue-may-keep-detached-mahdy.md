---
title: Only a rescue may keep detached terminals alive when their window closes
author: Mahdy
date: 2026-11-29
branch: dydev
cost: { minutes: 12, tokens: 502313 }
id: l-abecc731
scope: repo
status: active
src: agent
touches:
  - docs/superpowers/plans/2026-11-29-app-monitor-sync/phase-2-fixes.md
  - src/app/App.tsx
  - src/modules/spaces/lib/rescue.test.ts
  - src/modules/spaces/lib/rescue.ts
  - docs/superpowers/plans/2026-11-29-app-monitor-sync/agent-prompt-fixes.md
  - README.md
  - docs/README.md
  - docs/remote-serve.md
  - docs/superpowers/plans/2026-11-29-app-monitor-sync/phase-2.md
  - docs/superpowers/plans/2026-11-29-app-monitor-sync/plan.md
---

## Decided
`cleanup_webview` on WindowDestroyed now spares a `Detached` session only when its handoff id is in `PtyState.rescues`, the set of ids Rust minted for a rescue. `rescue_prepare` inserts the id before it detaches; `handoff_commit`, `handoff_rollback` and `rescue_rollback` remove it. `Preparing` is still spared for the target that is about to attach.

## Tried and ruled out
Spare every `Detached` session whose `handoff_to()` is another window (the Phase 2 change): an ordinary desktop handoff that stopped after `handoff_detach` and then lost its source window leaked a shell for the life of the app, because nobody ever attached or closed it. Filtering by `handoff_to()` alone cannot tell a rescue from a handoff whose target crashed.

## Watch out
Keep the lock order `rescues` then `attachment`; `spares_destroyed_window` reads the attachment first, so it copies phase/handoff/to out and drops that guard before locking `rescues`. Never hold the `sessions` write lock while doing either. `a_committed_rescue_is_forgotten` asserts the id leaves the set, and `a_window_closed_mid_handoff_still_kills_its_detached_terminals` covers the leak.

In the code: src-tauri/src/modules/pty/mod.rs `PtyState.rescues`, `spares_destroyed_window`, `rescue_prepare`, `rescue_rollback`; src-tauri/src/modules/pty/handoff.rs `handoff_commit`/`handoff_rollback`.
