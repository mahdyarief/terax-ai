# Round 1 fixes

Written 2026-12-10 by the reviewer, after reading `round-1-report.md` against
the code. Round 1 is not closed until these are in. This is still round 1:
**do not start Phase 3.**

All rules in `agent-prompt.md` and `execution.md` still apply (no restart of
`terax-remote`, no dev app beside the installed Terax, `-j 2` under
`systemd-run … -p MemoryMax=7G`, no `cargo fmt` or `biome --write`, stage only
your own files by path, never stash).

## What the review confirmed

The seven commits, the new tests (16 passed on rerun), the three binary sizes
and the reason Phase 2 was parked all match the report. Nothing below disputes
that work.

## Order

F0 → F1 → F2 → F3 → F4 → F5 → End. One commit per fix. Keep going between
fixes; park a fix only for a question the code cannot answer, and write it in
the report.

## F0: the workspace guard test (already edited, commit it)

`workspace_guard_tests::workspace_commands_reach_files_through_the_backend`
failed because `fs/extract.rs` was never listed in `HOST_ONLY`. The reviewer
added the entry (`"fs/extract.rs", 7, …`) and left it **uncommitted** in the
working tree.

- Check: `cargo test -p terax --lib -- workspace_guard` passes.
- Commit `src-tauri/src/modules/workspace_guard_tests.rs` alone:
  `test(fs): list the zip extractor's staging folder as host-only`.

The other failing test, `archive_restore_preserves_complete_working_tree_and_committed_history`,
is this machine's umask (`0077`); it passes under `umask 022`. Run the full
suite as `(umask 022; systemd-run … cargo test -j 2 --locked)` and say so in
the report. Do not change that test.

## F1: a hook that reports the same session must not touch the store

**Problem.** `agent_events.rs::handle_impl` calls `host.remember_session` on
every hook that carries a session id (every tool call).
`SpacesStore::set_leaf_session` (`spaces/mod.rs`) then always calls `apply`,
which bumps the space's revision, marks it dirty, rewrites
`terax-spaces.json` after the debounce and emits `spaces:changed`. A window
whose op carried the old revision gets a `Conflict` and reloads
(`spaceSync.ts`). So an agent at work makes every window reload its space,
again and again.

**Fix.** In `SpacesStore::set_leaf_session`, read the leaf's current
`session` under the same `doc` lock that locates it, and return without
calling `apply` when it already equals the new value (including `None` on a
leaf that has none). Report "unchanged" as success, so callers do not change.

**Test** (`spaces/mod.rs`): setting the same session twice leaves
`rev_of(space)` where the first call put it; setting a different id, and
clearing, each bump it once; clearing an already clear leaf does not.

## F2: a session must end when its agent ends, and only then

**Problem, two sides of one question: when is a stored session cleared?**

- *Too late.* It is cleared only on a `SessionEnd` hook. Whether every
  supported CLI really sends one is not known (`adapt.rs` maps the name for all
  of them, which proves nothing about the CLIs). An agent that exits without
  it leaves its id on the pane, and the next restart relaunches an agent the
  user had closed.
- *Too early.* When Terax quits, each agent gets a hangup and may send
  `SessionEnd` on its way out. If that hook still lands, it clears exactly the
  sessions a restart is supposed to resume. Round 1 did not test this.

**Find out first** (write what you found in the report, per agent you can
run on this machine; say "not checked" for the rest):

1. Does the CLI send `SessionEnd` when the user quits it normally?
2. Does it send one when its terminal is hung up?

**Fix.**

- Clear the pane's session when the detector reports `Transition::Exited`
  from live output (`agent_detect.process` in the reader loop of
  `pty/session.rs`), through `PtyEvents`. Do **not** clear from
  `agent_detect.finish`: that runs when the shell itself ends, which is also
  what an app quit looks like.
- Make the stored session survive an app shutdown: once shutdown has begun,
  `remember_session(.., None)` is ignored. Use the shutdown signal the app
  already has; if none reaches this code, park it with the options.

**Tests.** A live `Exited` clears; the reader's end (`finish`) does not; a
`SessionEnd` after shutdown began does not clear.

## F3: do not forget a session whose resume line was not typed

**Problem.** In the `Signal::Prompt` arm of `pty/session.rs`, `try_send` can
fail (input queue full) and `(resume.written)()` still runs, so the store
forgets a session nobody resumed.

**Fix.** Call `written` only when `try_send` succeeded. On failure keep the
log line; the session stays stored and the next restart tries again.

**Test.** Extend the existing resume test or add one beside it: with a
failed send, `written` is not called. If the queue cannot be filled from a
test without new seams, say so and cover the branch by a small pure helper
instead; do not add a test-only parameter to `run`.

## F4: say what happens to a server terminal

**Problem.** For an SSH workspace `session::spawn` returns before the resume
line is used (`remote.rs` passes `None`), so a server pane never resumes and
its stored id is never cleared. The report does not mention it.

**Fix (docs only in this round).** State it in `docs/restart.md` and under
"Deviations" in the report: agents in server terminals are not resumed yet.
Do not build it now; it belongs with the host on the server (Phase 8). Keep
private host names out of the docs.

## F5: a store test for the setting (was parked question 2)

Add the round-trip test for `terminalResumeAgents` in the preferences store
(default on, written, read back, change event mapped), beside the existing
store tests.

## End

1. Full checks from `execution.md` "Checks", with `umask 022` for cargo.
   Expected: no failing test at all.
2. Size gate again; the three limits are unchanged.
3. Append a section **"Fixes after review"** to `round-1-report.md`: one row
   per fix (commit, state, check that proves it), the answers to F2's two
   questions per agent, anything parked, and corrections to the report:
   the guard test failure was the zip extractor's, and the worktree test is
   the umask.
4. Add to "For the user to check": quit Terax Dev while an agent is running
   and confirm it resumes; quit an agent by hand, restart, and confirm the
   pane opens a plain shell.
5. Save one learning for F2 (when a pane's session is cleared and why not at
   shutdown) as a **new** file; never edit an existing one.
6. Commit, push `dydev`, and stop. Phase 2 (tasks 2.2 to 2.4) and Phase 3
   wait for the reviewer and the user.
