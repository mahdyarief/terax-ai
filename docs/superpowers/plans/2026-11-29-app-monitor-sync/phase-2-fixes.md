# Phase 2 fixes, then the live checks

**Status (2026-11-29):** done. A, B and C landed (`3624950`, `4d42221`,
`c51769c`). Step D found six more bugs, each fixed with a test: saved leaves
lacked PTY ids for unstarted terminals (`8bd1b10`), a failure after commit
dropped live shells (`65ac2f6`), a failed detach forgot the rescue
(`813fb5c`), a stale registry doubled tabs on rescue (`06a7bfd`), returnTo
came back after arrival (`6dfec27`), and the rate limit dropped the leave's
writes and a reload's session (`eca4d6e`, `6894012`, `abfde63`). Live checks
passed on `6894012`; aspirexc runs it.

This plan fixes what review of Phase 2 found, then runs the live checks.
**One agent** does all four steps in order: **A → B → C → D**. Each fix is
one commit on `dydev`, in the main working copy. The prompt is
`agent-prompt-fixes.md`.

| Step | Files |
|---|---|
| A | `src/app/App.tsx`, `src/modules/spaces/lib/*` |
| B | `src-tauri/src/modules/pty/{mod,handoff}.rs` |
| C | `src-tauri/src/modules/pty/session.rs` |
| D | none (live checks; tick `phase-2.md` Task 7) |

## Running the unix-only Rust tests

Unix-only Rust tests (`#[cfg(all(test, unix))]`, which includes every PTY
handoff test) **do not run on Windows**. Run them on aspirexc in a worktree
with its own target dir (`~/wt-fix`), so the service's clone (`~/terax-ai`)
is never touched before step D:

```
ssh -o BatchMode=yes dy-aspire 'cd ~/terax-ai && git fetch -q origin && git worktree add --detach ~/wt-fix origin/dydev'
git diff origin/dydev | ssh -o BatchMode=yes dy-aspire 'cd ~/wt-fix && git fetch -q origin && git reset -q --hard origin/dydev && git apply'
ssh -o BatchMode=yes dy-aspire 'cd ~/wt-fix/src-tauri && export PATH=$HOME/.cargo/bin:$PATH CARGO_TARGET_DIR=$HOME/wt-fix-target && cargo test --lib -- pty::'
```

- `git diff origin/dydev` includes committed and uncommitted work. Reset
  before each apply.
- The first build takes a while (a fresh target dir).
- On Windows, run narrow cargo tests per fix (`cargo test --lib -- <module>`),
  then one full cargo run and one full vitest run (one after the other)
  before step D.
- Remove the aspirexc worktree before step D:
  `git -C ~/terax-ai worktree remove --force ~/wt-fix; rm -rf ~/wt-fix-target`.

---

## Fix A: main's rescue listener cleans up after itself and shares the attach code

`src/app/App.tsx`, the `SPACE_RESCUE_EVENT` listener (added in `e88bee0`).

Problems:

1. **A failure part-way leaves dead tabs in `main`.** The listener runs
   `pty_attach`, `queueHandoffReplay` and `attachTabsForSpace`, then
   commits, then `assignSpaceToWindow`. If anything after the attach throws,
   it reports `remote_rescue_done` with an error. The server then rolls the
   PTYs back to the relay and closes the relay, which kills them. But
   `main` still shows the tabs it attached, with dead shells, and keeps the
   queued replays.
2. **No `adoptWorkspaceEnv`.** Restored tabs spawn and attach in whatever
   env `main` has active. A WSL or SSH space would attach or spawn in the
   wrong environment. The live handoff path calls
   `adoptWorkspaceEnv(meta.env)` before attaching.
3. **`main` does not take the space locally before attaching.** The live
   path calls `applyHostChanged(... hostWindowLabel: windowLabel)` first, so
   persistence cannot skip or clear the space's saved state mid-attach. The
   rescue only assigns the host at the very end.
4. **A space unknown to `main`'s in-memory registry** (created in the browser
   after `main` booted, if `refreshRegistry` has not caught up) makes
   `assignSpaceToWindow` and `setReturnTo` silent no-ops, because they `map`
   over `get().spaces`. The host on disk then stays the dead relay.
5. **The attach code is duplicated.** `phase-2.md` asked for a shared
   `adoptTabs`, and the listener copies the `SPACE_TABS_MOVED_EVENT` attach
   half instead.

Tasks:

- [x] **Extract a shared helper**, `adoptIncomingTabs`, inside the same
  effect (it needs the effect's closures). It runs these steps, in order:
  1. Take the space locally: `useSpaces.setState(applyHostChanged(..., windowLabel))`.
  2. Resolve `meta` (in memory, else `loadAll()`), then
     `await adoptWorkspaceEnv(meta.env)`.
  3. `stampHandoffAttachments` + `hydrateTabs({keepPty: true})` +
     `attachTabsForSpace`.

  It takes no PTY attach of its own, because the callers attach once per
  handoff. It returns the created tab ids.
  - The `SPACE_TABS_MOVED_EVENT` handler uses it with **no behaviour
    change**. Its ACK, correction, `abandonedHandoffsRef`,
    `incomingHandoffsRef` and `releaseHandoff` paths stay as they are.
    Re-run `src/app` and `src/modules/spaces` tests; they must stay green.
  - The rescue listener uses it for each space.
- [x] **Make the rescue all-or-nothing on the frontend.** Track every tab id
  the rescue created (spaces and "Recovered terminal" tabs) and every PTY id
  it queued. On any error after `pty_attach`:
  - `dropHandoffReplays(ptyIds)`;
  - remove those tabs without closing their PTYs, using
    `detachTabsForHandoff(spaceId, { isMovable: t => ids.has(t.id), fallbackSpaceId: null, tabIds })`,
    the same way `releaseHandoff` does;
  - give each space back locally (`applyHostChanged` → `fromWindow`);
  - then send `remote_rescue_done` with the error.
  Extract this into a small function that can be unit-tested with fakes.
- [x] **Merge disk spaces into memory before assigning.** Add any space from
  `loadAll().spaces` missing in `useSpaces` with
  `useSpaces.setState(s => ({ spaces: [...s.spaces, ...missing] }))`. Then
  `assignSpaceToWindow` and `setReturnTo` find it. Do this before step 1 of
  the helper.
- [x] **Check the server's rollback after `main`'s attach.** `main`'s
  `pty_attach` moves the PTYs to `Attaching`/`Attached` on host `main`, so
  the server's `rescue_rollback` must still return them to the relay. Read
  `handoff.rs` (`rollback`) and `attachment.rs` (`rollback` from
  `Attaching`).
  - If rollback from `Attaching` already works, note it in the commit
    message.
  - If it does not, fix it in Rust as part of step B, with a unix test
    `a_rescue_rolled_back_after_main_attached_returns_to_the_relay`.
- [x] Tests (vitest):
  - the cleanup function (tabs removed, replays dropped, hosts given back,
    error reported);
  - merging missing spaces;
  - existing handoff tests still pass.
- [x] Commit: `fix(spaces): a failed rescue leaves nothing behind in main, and
  uses the handoff's attach path`.

## Fix B: a stuck desktop handoff no longer leaks its shells

`src-tauri/src/modules/pty/mod.rs` (`spares_destroyed_window`, added in
`1790fa6`).

Problem:

`cleanup_webview(WindowDestroyed)` now spares `Detached` sessions whose
`handoff_to()` is another window. That is right for a rescue, which `main`
attaches next. It also spares an **ordinary** desktop handoff that stopped
after `pty_detach`, when the source window is then closed:

- the target crashed, or never answered;
- the source closed before it rolled back.

Before Phase 2 those shells were killed with their window. Now nothing ever
reaps them, so a shell process leaks for the life of the app.

Decision (settled):

- Spare `Detached` **only for rescues**. Rust mints rescue handoff ids
  itself, so it can remember them:
  - add a `rescues: Mutex<HashSet<u64>>` to `PtyState`;
  - `rescue_prepare` inserts the handoff id;
  - `handoff_commit` and `handoff_rollback` (and `rescue_rollback`) remove
    it.
- `spares_destroyed_window` returns true for `Detached` only when
  `attachment.handoff_id()` is in `rescues` and `handoff_to() != label`.
- `Preparing` stays spared as before.

Tasks:

- [x] Implement the above. A process-wide set is fine, since ids are unique
  per process.
- [x] Tests (unix, in the `mod.rs` test module; run them on aspirexc as
  described above):
  - `a_window_closed_mid_handoff_still_kills_its_detached_terminals`: a
    plain `handoff_prepare` + `handoff_detach` from `space-a` to `main`,
    then `cleanup_webview("space-a", WindowDestroyed)`. The session is
    gone and the child is killed. Reuse the `wait_for` / `waitpid` pattern
    from `destroying_a_webview_closes_exactly_its_terminals`.
  - The existing `a_rescued_terminal_survives_its_relay_closing` still
    passes.
  - `a_committed_rescue_is_forgotten`: after attach + commit, the id is no
    longer in `rescues`.
- [x] Run all of `pty::` on aspirexc, plus `cargo test --lib -- pty` on
  Windows.
- [x] Commit: `fix(pty): only a rescue keeps detached terminals alive when
  their window closes`.
- [x] Learning, via `trail note`: why `Detached` is spared only for rescues.

## Fix C: the replay wake-up test fails on Linux

`src-tauri/src/modules/pty/session.rs`, test
`replay_changes_wake_a_subscriber_and_resume_exactly_after_the_checkpoint`
(around line 1110–1150).

Facts:

- It fails 5 out of 5 runs on aspirexc at `8e39ca3`, at
  `assert!(*notices.borrow() > checkpoint)` (line 1143).
- `session.rs` was not changed by Phase 2. The last change was `afd7767`,
  which only added a `cfg`.
- Unix tests never run on Windows, so this was probably broken without
  anyone noticing.

Likely cause, to confirm: the `watch` receiver `notices` already holds an
unseen change from the first output ("one"). So `notices.changed()` returns
at once, before the second write, with a value `<= checkpoint`. If that is
the cause, the fix belongs in the **test**: call `notices.borrow_and_update()`
right after taking `checkpoint`.

Tasks:

- [x] Reproduce on aspirexc in `~/wt-fix` with its own target dir, as
  described above.
- [x] Find the real cause. Read the test and `Session`'s replay notification
  code. If the cause is in production code (a change that is not
  published), fix it there instead and say so in the commit. Do not
  weaken the assertion.
- [x] Run the test 20 times in a loop: all must pass. Then run all of
  `pty::` on aspirexc.
- [x] Commit: `test(pty): ...` or `fix(pty): ...`, depending on where the
  cause was.
- [x] Learning, via `trail note`: unix-only PTY tests must be run on Linux
  (aspirexc) because Windows CI and local runs skip them.

## D: Phase 2 live checks

After A, B and C are pushed. Phase 2 Task 7 in `phase-2.md` lists the
scenarios. The deploy steps are in `agent-prompt-fixes.md`.

- [x] Deploy `dydev` HEAD to aspirexc. Tell the user first.
- [x] Run every Task 7 scenario and tick them in `phase-2.md`.
- [x] Update the Status lines in `phase-2.md`, `plan.md` and this file.
