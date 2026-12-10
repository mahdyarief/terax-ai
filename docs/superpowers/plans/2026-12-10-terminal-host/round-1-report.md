# Round 1 report: terminal host

Written 2026-12-10 by the round-1 agent. Follows "The round report" in
`execution.md`. The reviewer sees this repository, not the conversation.

## Summary

Track B.1 (the release version check) and Phase 1 (agents resume after a
restart) are implemented, tested and pushed on `dydev`. Phase 2's Task 2.1 is
in: the PTY engine reports through a `PtyEvents` trait and `session.rs` names no
Tauri type. Tasks 2.2 to 2.4 are **parked**: the plan says `hub.rs`,
`attachment.rs` and `presentation.rs` stay in the app while `session.rs` moves
out, but `session.rs` imports all three (plus `WorkspaceEnv`), so the move is a
design change, not a file move (see "Parked questions"). Both design notes for
Phases 3 and 4 are written from the code and from upstream's stale
`migration-v0.10` ref. No app check was run: the installed Terax was running and
the rules forbid starting a dev build beside it.

A review followed (`round-1-fixes.md`) and is answered in "Fixes after review"
at the end: six fixes, in, with the full suite green and the size gate still
holding.

## Commits

| Commit | Step | What |
|---|---|---|
| `f1707bcf` | S1 | `ci(release)`: fail a dy release when the tag and the versions disagree (`scripts/check-release-version.mjs` + test + workflow step) |
| `82da19fe` | S2 / 1.2 | `feat(agents)`: a resume command per agent, with the session id validated |
| `da243cd7` | S2 / 1.1 | `feat(agents)`: keep the agent session id on the pane that runs it |
| `e69cfd54` | S2 / 1.3 | `feat(agents)`: relaunch a pane's agent with its session after a restart |
| `391a7b0b` | S2 / 1.4 | `docs`: what a Terax restart keeps, the CHANGELOG entry, the learning |
| `9ac518da` | S3 / 2.1 | `refactor(pty)`: report through a `PtyEvents` trait, not an `AppHandle` |
| (this commit) | S4 + End | `docs(plan)`: `phase-3-design.md`, `phase-4-design.md`, this report, Status line |

`2146933a` (S0, the plan folder) was pushed before S1.

## Tasks

| Task | State | Reason |
|---|---|---|
| B.1 | done | script + 7 vitest cases + workflow step before any dependency install |
| 1.1 | done | `TabOp::SetLeafSession`, `find_leaf_of_pty`, `SpacesStore::set_leaf_session`, `AgentHost::remember_session` |
| 1.2 | done | `agent_resume.rs`, flags checked against each CLI's help or docs |
| 1.3 | done (code + tests); **app check not run** | resume line typed on `OSC 133;A`, store cleared as it is written |
| 1.4 | done | `docs/restart.md`, `docs/README.md` entry, CHANGELOG, learning |
| 2.1 | done | `PtyEvents`, `AppEvents` in `pty/mod.rs` |
| 2.2 | **parked** | the engine cannot leave the app without `hub.rs`, `attachment.rs`, `presentation.rs` and `WorkspaceEnv`, which the plan keeps in the app |
| 2.3 | **parked** | `shell_init` already takes the control environment as a parameter (`Option<ShellControlEnv>`); what remains is the type's home, which moves with 2.2 |
| 2.4 | **parked** | depends on 2.2 (the agent must spawn through the crate) |

## Checks

Every command below was run from `src-tauri/` under
`systemd-run --user --scope -q --working-directory=$PWD -p MemoryMax=7G … -j 2`
unless it is a frontend command.

| When | Command | Result |
|---|---|---|
| S1 | `node scripts/check-release-version.mjs v0.9.9-dy` | exit 0, "matches every version" |
| S1 | `node scripts/check-release-version.mjs v1.0.0-dy` | exit 1, five mismatches listed |
| S1 | `pnpm exec vitest run src/app/check-release-version.test.ts` | 7 passed |
| S1 | `pnpm exec tsc --noEmit -p .`, `pnpm exec biome check src/app/check-release-version.test.ts` | pass |
| 1.2 | `cargo test -p terax --lib -- agent_resume` | 5 passed |
| 1.1 | `cargo test -p terax --lib -- agent_session a_leaf_keeps a_shell_is_found an_unknown_agent` | 4 passed |
| 1.1 | `cargo test -p terax --lib -- before_agent_sessions` | 1 passed (an older file loads and writes back unchanged) |
| 1.3 | `cargo test -p terax --lib -- a_restored_pane_types_its_resume_line prompt_mark` | 2 passed |
| each Rust task | `cargo clippy -p terax --lib --tests -- -D warnings` | clean |
| 2.1 | `cargo test -p terax --lib -- modules::pty` | 285 passed, 1 ignored |
| end of round | `cargo test -j 2 --locked` (full) | 1376 passed, **2 failed, both pre-existing** (below) |
| end of round | `pnpm test` | 411 files, 5323 passed, 52 skipped |
| end of round | `pnpm lint` | exit 0, 147 warnings (baseline; the diagnostics limit was hit) |
| end of round | `pnpm check-types` | exit 0 |
| size gate | `pnpm tauri build --no-bundle`, `cargo build --release -p terax-agent` | both exit 0 |

Tests added by this round:

- `scripts/check-release-version` — `src/app/check-release-version.test.ts`: "accepts a tag that matches every file", "rejects a tag that disagrees with package/tauri/cargo/agent", "compares the wix version without the dy suffix", "reads the repository's own versions, which match its version".
- `src-tauri/src/modules/agent_resume.rs`: `known_agents_get_their_own_resume_argv`, `a_session_id_a_shell_would_have_to_quote_is_refused`, `a_session_id_is_bounded`, `every_agent_the_hook_protocol_names_can_resume`, `the_line_is_the_argv_joined_for_the_shell`.
- `spaces/ops.rs`: `a_leaf_keeps_the_agent_session_a_hook_reported`, `an_unknown_agent_or_a_session_id_a_shell_would_quote_is_refused`, `a_shell_is_found_by_its_id_only_in_its_own_run`.
- `spaces/mod.rs`: `a_file_from_before_agent_sessions_loads_and_writes_back_unchanged`.
- `agent_events.rs`: `a_hook_records_the_agent_session_and_a_session_end_clears_it`.
- `pty/agent_detect.rs`: `a_prompt_mark_tells_a_restore_the_shell_can_take_input`.
- `pty/session.rs`: `a_restored_pane_types_its_resume_line_once_the_shell_draws_a_prompt` (types the line once after the first of two prompt marks, and the store-clearing callback runs exactly once).

### The two failing tests, and why they are not this round's

Both fail on `dydev` for reasons in code this round did not touch:

- `modules::workspace_guard_tests::workspace_commands_reach_files_through_the_backend`
  fails with `fs/extract.rs: 7 direct host call(s); go through
  backend_for(workspace)`. `fs/extract.rs` arrived in `1979d9c0 feat(explorer):
  extract a zip archive beside itself`, the commit before this round began.
- `modules::git::task_worktree_tests::archive_restore_preserves_complete_working_tree_and_committed_history`
  fails on file modes after an archive restore (`0o100` where `0o111` is
  expected). The git task-worktree module was not modified in round 1.

## Sizes

Measured 2026-12-10 with the size gate's own commands, Linux x86_64, release.

| Binary | Bytes | Baseline | Limit | Verdict |
|---|---|---|---|---|
| `src-tauri/target/release/terax` | 20,614,200 | 20,597,816 | baseline + 0.5 MB (21,122,192) | holds; +16,384 bytes |
| `src-tauri/target/release/terax-agent` | 3,481,152 | 3,483,520 | 5 MB (5,242,880) | holds; 2,368 bytes smaller |
| `src-tauri/target/release/terax-cli` | 514,704 | 514,704 | baseline ± 10 KB | holds; byte-identical |

The two musl agents were **not rebuilt** in this round: `pnpm build:agent`
needs the musl targets and zig on this machine, and no `terax-agent` source
changed (Task 2.4 is parked), so the files installers carry are the ones the
baseline measured. That is a gap, not a pass: the next round that touches
`terax-agent` must rebuild and measure them.

## Checked in the real app

Nothing. The installed Terax was running (`pgrep -x terax` found it) and the
rules forbid `pnpm dev:app` beside it; `terax-remote` was not running. Nothing
was closed or restarted.

## For the user to check

Close the installed Terax first, then:

1. `pnpm dev:app` (Terax Dev, its own identifier and data).
2. In two panes, start Claude Code (or Codex) and send one prompt each, so both
   report a session id.
3. Quit Terax Dev and start it again.
   **Expected:** both panes come back in the same conversations (`claude
   --resume <id>` typed into the fresh shell), no duplicate prompt line, and the
   saved `terax-spaces.json` of Terax Dev no longer has a `session` field for
   those panes after the line is typed.
4. Settings → General → Terminal: turn **Resume agents after a restart** off,
   repeat steps 2–3. **Expected:** both panes open plain shells in the saved
   folder.
5. With one agent pane open, run `terax --remote-serve` (or use the existing
   service) and reload `/app` on the dev server. **Expected:** the pane's agent
   still shows its session in the pane; `/app` shows the same terminal.
6. Phase 2 spot check (no behaviour should have changed): open, type, resize,
   split, close a pane, reload `/app`, and one server terminal over SSH if a
   host is configured.
7. Quit Terax Dev while an agent is running, start it again.
   **Expected:** the pane comes back in that conversation (this is the
   shutdown guard: the agent's hangup must not have cleared the id).
8. Quit an agent by hand (`/exit`, or Ctrl-D) in a pane, then quit and restart
   Terax Dev. **Expected:** that pane opens a plain shell in its saved folder —
   no resume line — while the panes from step 7 still resume.

## Parked questions

**1. Phase 2's file split contradicts the code (Tasks 2.2, 2.3, 2.4).**
`plan.md` moves `session.rs`, `queue.rs`, `replay.rs`, `output.rs`,
`unix_reader.rs`, `da_filter.rs`, `agent_detect.rs`, `facts.rs`,
`shell_init.rs`, `foreground.rs`, `terminal_colors.rs` and `wake.rs` into
`terax-pty-core`, and keeps `hub.rs`, `gate.rs`, `wire.rs`, `protocol.rs`,
`view.rs`, `attachment.rs`, `presentation.rs` in the app. The engine imports the
kept half today:

- `session.rs` → `super::hub::{Command, Hub}`, `super::attachment::{AttachToken,
  Attachment, LeaseEpoch}`, `super::presentation::PresentationClass`,
  `crate::modules::workspace::WorkspaceEnv`.
- `queue.rs` → `super::presentation::IMMEDIATE_BYTES`.
- `shell_init.rs` → `crate::modules::control::ShellControlEnv`,
  `crate::modules::workspace`.

A crate cannot import from the app crate, so the move needs one of these:

- **Option A (recommended): a small sink trait in the crate.** `terax-pty-core`
  defines `PtySink` (register/unregister/wake, the three `Hub` calls
  `session.rs` makes), `PresentationClass` and the attachment types move into
  the crate and the app re-exports them. `hub.rs` stays where it is and
  implements `PtySink` (`Arc<dyn PtySink>` on `Host`, exactly like `PtyEvents`
  now). Cost: one trait, ~60 lines; no dependency, no behaviour change.
- **Option B: move `hub.rs`, `attachment.rs` and `presentation.rs` too.** Simplest
  mechanically, but the crate then holds the webview-facing half the plan keeps
  out, and Phase 5's app-side mirror has less to attach to.
- **Option C: leave Phase 2 for round 2** and go straight to Phase 3 on the
  engine as it is. Cheapest now, but the host would grow inside the app crate
  and the split gets harder later.

**2. Muscle-memory check for `terminal.resumeAgents`.** The setting exists, is
persisted, defaults on, and is in Settings → General → Terminal, but no
automated test covers the round trip through the preferences store. Nothing
blocks; say if a store test is wanted in round 2.

## Deviations

- **Task 2.3's substance is already in the code.** `shell_init::build_command`
  takes `control: Option<ShellControlEnv>` from `pty_open`; it never reads
  `ControlState`. Only the type's home is left, which is why the task is parked
  with 2.2 instead of rewritten.
- **The resume command is not in the shell integration.** It is typed by the
  reader thread on `OSC 133;A`, which is one place instead of six shell
  dialects. The plan allows either ("written by Rust after the shell's first
  prompt mark"); the learning records why.
- **`terminal.resumeAgents` is read in the frontend**, because settings never
  reach Rust in this codebase (no settings store on the Rust side; the app
  passes what Rust needs, as it does for `colors` and `blocks`).
- **`biome check` on the touched frontend files is red on import order and on
  formatter lines this round did not write** (for example `isLeaseRefusal` in
  `pty-bridge.ts`, untouched). `pnpm lint` (the project's own check) is green.
  Fixing it would mean reformatting whole import blocks and lines outside this
  change, which the hard rules forbid; it is recorded here instead of done.
- **The learning was saved as a new file.** `trail note` appended to the
  existing 2026-12-09 learning ("one learning per session"); the rules say never
  edit an existing learning, so that file was restored and
  `.trail/learnings/2026-12-10-an-agents-session-id-lives-on-its-pane-mahdy.md`
  was written instead.

## Not checked

- **Windows:** all PTY tests are `#[cfg(all(test, unix))]`; the `agent_resume`
  and store tests are platform-free but the resume path itself (reader thread,
  prompt mark) was only exercised on Linux. The `cargo check --target
  x86_64-pc-windows-gnu` cross-check was not run (target not installed).
- **macOS:** nothing was built or run.
- **A server terminal over SSH:** no host is configured on this machine, so the
  SSH path and `/app` through `terax-remote` were not exercised.
- **The real app:** see above; the six checks are listed for the user.
- **The two musl agents:** not rebuilt (no `terax-agent` change in this round).
- **Upstream `migration-v0.10`:** the fetch failed ("couldn't find remote ref"),
  so the note reads the stale ref (`2e1a7f79`). It contains no PTY-lifetime work
  yet, which is recorded in `phase-3-design.md` rather than assumed away.

## Fixes after review

Responds to `round-1-fixes.md`. One commit per fix, in the order F0 → F5, and
every check below was rerun on the final tree.

| Fix | Commit | State | Check that proves it |
|---|---|---|---|
| F0 — the workspace guard test | `52cb0474` | done | `cargo test -p terax --lib -- workspace_guard`: 3 passed |
| F1 — a repeated session must not write | `8e0344f8` | done | `the_same_session_is_not_written_twice` (same id and a clear answer "already there"; a different id, a set leaf being cleared, and an unknown agent do not); `modules::spaces::` 46 passed |
| F2 — a session ends with its agent | `cd20a32f` | done | `an_agent_seen_to_exit_forgets_its_session` (live `133;D` while armed clears, once), `a_shell_that_ends_is_not_an_agent_exit` (the reader's end does not), `a_clear_after_shutdown_began_is_dropped` |
| F3 — a dropped resume line keeps the session | `776cc8bc` | done | `a_resume_line_that_never_reached_the_shell_keeps_its_session` over `forget_after_send`; the resume test still types exactly once |
| F4 — server terminals | `640ca3f4` | done (docs) | `docs/restart.md` says agents in server terminals are not resumed yet, and the Deviations below repeat it |
| F5 — the setting's store test | `5f4bc8f3` | done | `src/modules/settings/terminalResumeAgents.test.ts`: default on, key written, read back, change event mapped (4 passed) |

### What F2 asked about, per agent

The question: does a CLI send `SessionEnd` when the user quits it normally, and
does it send one when its terminal is hung up? Answered from
`modules::agent.rs` (which hooks Terax installs) and the adapters in
`terax-control-protocol/src/hook/adapt.rs`; nothing was driven by hand.

| Agent | `SessionEnd` hook installed | Normal quit | Terminal hung up |
|---|---|---|---|
| Claude Code | yes (`SessionEnd`, 5 s) | **not checked** | **not checked** |
| Codex | **no** — its spec has no `SessionEnd` | — (nothing can arrive) | — |
| Gemini CLI | yes (`SessionEnd`) | **not checked** | **not checked** |
| Pi | yes (`session_shutdown` → `SessionEnd`) | **not checked** | **not checked** |
| OpenCode | no installer in `agent.rs` | — | — |
| Grok | no installer in `agent.rs` | — | — |

Not checked means: observing it needs an agent quitting inside a real PTY with
the control server answering the hook, which this round did not set up. The
fix does not depend on the answer — the clear now comes from live detection,
and a `SessionEnd` that arrives after shutdown began is dropped — but the row
is a gap, not a pass.

The codex row is what makes the "too late" half of the bug real: a codex pane
whose agent the user closed kept its id and would have been relaunched on the
next start.

### Corrections to this report

- **The guard test failure was the zip extractor's.**
  `workspace_commands_reach_files_through_the_backend` failed because
  `fs/extract.rs` (from `1979d9c0`) was not in `HOST_ONLY`; the entry and its
  reason are now committed. The earlier text named the test but not the cause.
- **The worktree test failure is this machine's umask, not the code.**
  `archive_restore_preserves_complete_working_tree_and_committed_history`
  compares file modes and fails under `umask 0077`; under `umask 022` it passes.
  The full suite was rerun as `(umask 022; systemd-run … cargo test -j 2
  --locked)` and nothing fails. The test itself was not changed.
- **`SpacesStore`'s rev behaviour is tested through a pure predicate, not the
  store.** The review asked for a `rev_of` assertion in `spaces/mod.rs`; a
  `SpacesStore` needs a `tauri::AppHandle`, and building one in a unit test
  means enabling tauri's `test` feature (`mock_app`), which is a dependency
  change this round was not authorised to make and would ship mock-app code in
  release builds. The decision itself (`ops::session_is_already`, called under
  the documenting lock before `apply`) is tested, and `apply` is unreachable
  when it answers true. Parked as the one place this section is weaker than
  asked.

### Checks after the fixes

| Command | Result |
|---|---|
| `(umask 022; cargo test -j 2 --locked)` (whole workspace) | exit 0, no failing test |
| `cargo test -j 2 --locked -p terax --lib` | 1383 passed, 0 failed, 6 ignored |
| `pnpm test` | 412 files, 5327 passed, 52 skipped |
| `pnpm lint` | exit 0, 147 warnings (baseline) |
| `pnpm check-types` | exit 0 |
| `cargo clippy -p terax --lib --tests -- -D warnings` | clean |

### Sizes after the fixes

| Binary | Bytes | Round 1 | Limit | Verdict |
|---|---|---|---|---|
| `terax` | 20,615,224 | 20,614,200 | 21,122,192 | holds (+1,024) |
| `terax-agent` | 3,481,152 | 3,481,152 | 5,242,880 | holds (unchanged; no `terax-agent` source changed) |
| `terax-cli` | 514,704 | 514,704 | 514,704 ± 10 KB | holds (unchanged) |
