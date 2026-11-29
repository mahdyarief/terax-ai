---
title: "Unix-only PTY tests must be run on Linux, and watch receivers hold stale changes"
author: Mahdy
date: 2026-11-29
branch: dydev
cost: { minutes: 12, tokens: 502313 }
id: l-95c653b2
scope: repo
status: active
src: agent
touches:
  - docs/superpowers/plans/2026-11-29-app-monitor-sync/phase-2-fixes.md
  - src-tauri/src/modules/pty/handoff.rs
  - src-tauri/src/modules/pty/mod.rs
  - src/app/App.tsx
  - src/modules/spaces/lib/rescue.test.ts
  - src/modules/spaces/lib/rescue.ts
  - docs/superpowers/plans/2026-11-29-app-monitor-sync/agent-prompt-fixes.md
  - README.md
  - docs/README.md
  - docs/remote-serve.md
---

## Decided
All `src-tauri/src/modules/pty` tests are `#[cfg(all(test, unix))]`, so Windows CI and local `cargo test` report zero pty tests and still pass. Run them on aspirexc (`~/wt-fix` worktree, its own CARGO_TARGET_DIR) before trusting any pty change. The failing `replay_changes_wake_a_subscriber_and_resume_exactly_after_the_checkpoint` was a test bug: the `watch` receiver was created before the checkpoint, so it already held the "one" write as unseen and `changed()` returned immediately with the checkpoint's own value. The test now calls `notices.borrow_and_update()` right after taking the checkpoint.

## Tried and ruled out
Changing production replay notifications: `Session::subscribe_replay` was already publishing every write, and the assertion was sound. Firing the second write earlier or restarting the receiver would have hidden the same test bug.

## Watch out
A `tokio::sync::watch` receiver marks changes seen only when consumed or `borrow_and_update`d; taking a sequence number from the sender is not a read. Any "wakes after checkpoint" test must drain before waiting. Expect ~296 pty tests on Linux, not the zero Windows reports.

In the code: src-tauri/src/modules/pty/session.rs `replay_changes_wake_a_subscriber_and_resume_exactly_after_the_checkpoint`; `Session::subscribe_replay`/`replay_sequence`.
