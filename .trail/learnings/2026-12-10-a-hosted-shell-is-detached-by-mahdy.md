---
title: "A hosted shell is detached by the view, not closed by the killer"
author: Mahdy
date: 2026-12-10
branch: dydev
id: l-73bbe067
scope: repo
status: active
src: agent
touches:
  - docs/superpowers/plans/2026-12-10-terminal-host/plan.md
---

## Decided
A Session now knows whether its shell belongs to the terminal host (`Parts::hosted`), and only that session's quit path detaches (`Session::detach`). `Session::end` and `Drop` do nothing for a detached view; a tab close still calls `end`, which closes the shell on purpose. In-process fallback shells stay ours: quitting ends them, because a host that failed to start would otherwise leave them orphaned.

## Tried and ruled out
Leaving `reap` as it was and only documenting the detach: the killer always sent `PtyClose`, so quitting Terax would have ended every hosted shell — the exact promise of `terminal.host`. Relying on `RemoteChild::drop`'s `detach` flag alone was also not enough, because `Session::drop` calls the cloned killer before that child is dropped.

## Watch out
Any new "let go of this terminal" path must say which of the two it means. `killer.kill()` is never a detach; `session.detach()` is. Also, the agent's dependency guard is about an async runtime, not the crate name `tokio`: the engine may use `tokio::sync` only, and the test walks the source to keep it that way.

In the code: src-tauri/crates/terax-pty-core/src/session.rs (`Parts::hosted`, `Session::detach`/`end`), src-tauri/src/modules/pty/mod.rs (`detach_every_shell`, `reap`), src-tauri/src/modules/pty/remote.rs (`parts(..., detach)`), src-tauri/crates/terax-workspace-core/tests/dependencies.rs.
