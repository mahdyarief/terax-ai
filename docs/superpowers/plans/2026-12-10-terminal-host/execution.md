# Terminal host: execution plan

How `plan.md` gets built: by one agent, in one working copy, on the machine the user works on. `plan.md` says what and why; this file says in what order, with which checks, and where to stop.

## Rounds

The work runs in rounds. Inside a round the agent does not stop: it goes from one step to the next without waiting for anyone. A round ends with a written report and a full stop. The next round starts only after the report was reviewed and approved in writing.

| Round | Steps | What the user has at the end | Gate to the next round |
|---|---|---|---|
| 1 (this run) | S1, S2, S3, S4 | Agents resume after a restart; the PTY engine is its own crate; two design notes | A reviewer checks `round-1-report.md` against the code, the user does the app checks listed in it once, and the design notes are approved |
| 2 | Phases 3, 4, 5, all behind `terminal.host` (default off) | Shells survive a restart or update when the setting is on | One check by the user at the end; then Phases 6 to 8 are planned |

### Round 1

| Step | Work | Ends with |
|---|---|---|
| S0 | Commit the plan folder (done 2026-12-10; push it with S1) | one docs commit |
| S1 | Track B.1: the release fails when the tag and the versions disagree | one commit, pushed |
| S2 | Phase 1: agents resume after a restart (Tasks 1.1 to 1.4) | four commits, pushed; go straight on to S3 |
| S3 | Phase 2: `terax-pty-core` (Tasks 2.1 to 2.4) | four or more commits, pushed; go straight on to S4 |
| S4 | Look at upstream 0.10 (`terax-vt`, `terax-state`, its PTY lifetime work), then write `phase-3-design.md` and `phase-4-design.md` | two design notes, pushed |
| End | Write `round-1-report.md`, commit, push | **full stop** |

Round 2, Phases 6 to 8 and Track B.2 to B.4 are not part of this run. Do not start Phase 3, even if everything is green and time is left.

S1 and S2 do not depend on each other. S3 depends on nothing in S2 but comes after it so that a user-visible win lands first.

### What does not wait for a person in round 1

- **Automated checks never wait.** Every task runs its tests, clippy, typecheck and lint before its commit, and every step ends with the full suites and the size gate. A red check is fixed before the next task, not collected for the end.
- **Checks in the real app are collected for the end.** If Terax Dev can be run under the rules (see "Verification" in `agent-prompt.md`), run the step's "Done when" and record what you saw. If it cannot, write the exact steps into the report under "For the user to check" and go on. Never mark such a step verified.
- **A question does not stop the round.** When a task hits a "Park and ask" case below, park that task: leave its box unticked, write the question into the report with two to four options and your recommendation, and continue with everything that does not depend on the answer. If a whole step depends on it, skip to the next step. Stop early only when nothing is left that can be done without the answer.

## The loop for every task

1. Read the task in `plan.md` and run `trail ask "<the task>" --source`. Read the learnings it prints before the code.
2. Before changing a function, run `trail callers <symbol> --depth all` and list every caller, test and fixture the change reaches.
3. Write the task's test first and see it fail for the right reason.
4. Make it pass with the smallest change. No new dependency without asking.
5. Run the task's checks (table below). Fix only what you introduced.
6. Tick the task's box in `plan.md` in the same commit. Run `trail check`, then commit by path.
7. If the task settled something the code cannot show, save a learning and commit it with the change.

A task that turns out to contradict `plan.md` or the code is not forced through: stop, write what you found, and ask.

## Checks

| When | Command (from the repo root unless noted) |
|---|---|
| Every Rust task | `cd src-tauri && systemd-run --user --scope -q --working-directory=$PWD -p MemoryMax=7G cargo test -j 2 --lib -- <filters>` |
| Every Rust task | `cd src-tauri && systemd-run --user --scope -q --working-directory=$PWD -p MemoryMax=7G cargo clippy -j 2 --lib --tests -- -D warnings` |
| A task touching a crate under `src-tauri/crates/` | the same two with `-p <crate>` |
| Every frontend task | `pnpm exec vitest run <files>`, `pnpm exec tsc --noEmit -p .`, `pnpm exec biome check <your files>` |
| End of a phase | full `cargo test -j 2 --locked`, then (never at the same time) full `pnpm test`; `pnpm lint`; `pnpm check-types` |
| End of a phase | the size table below |

Before any cargo or vitest run, `free -m` must show more than 4 GB available. If it does not, wait; do not free memory by stopping anything.

## Size gate (end of S2, S3 and every later phase)

Build once: `systemd-run --user --scope -q --working-directory=$PWD -p MemoryMax=7G env CARGO_BUILD_JOBS=2 pnpm tauri build --no-bundle`, then `cd src-tauri && cargo build -j 2 --release -p terax-agent`.

| Binary | Baseline (2026-12-10) | Limit |
|---|---|---|
| `src-tauri/target/release/terax` | 20,597,816 bytes | baseline + 0.5 MB for the whole plan |
| `src-tauri/target/release/terax-agent` | 3,483,520 bytes | 5 MB |
| `src-tauri/target/release/terax-cli` | 514,704 bytes | unchanged (± 10 KB) |

Write the three numbers into the phase's **Status** line in `plan.md`. Over the limit means the phase is not done: find what grew (`cargo bloat` is not installed; compare `cargo tree -e normal` before and after, and ask before installing anything).

The release build is for measuring. It is never copied to `~/.local/bin` in this run.

## Per-step detail

### S0: commit the plan (done)

Stage `docs/superpowers/plans/2026-12-10-terminal-host/` and `.trail/learnings/2026-12-09-the-monitor-never-resizes-a-shell-mahdy.md` (it holds the learning for this plan's decisions) by path. Message: `docs(plan): terminal host`. Push.

### S1: Track B.1

- Add a job step at the top of `.github/workflows/release-dy.yml` that fails when the tag (without the leading `v`) differs from the version in `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` (`[package]`), `src-tauri/crates/terax-agent/Cargo.toml`, or the wix version in `src-tauri/tauri.windows.conf.json` (which drops the `-dy` suffix: compare without it).
- Put the comparison in `scripts/check-release-version.mjs` so it runs locally: `node scripts/check-release-version.mjs v0.9.9-dy` exits 0 today.
- Test: `scripts/check-release-version.test.mjs` (vitest picks up `scripts/**` only if the config says so; check `vitest.config.*` first and follow what `scripts/` already does) covers a match, a mismatch in each file, and the wix suffix rule.
- Do not push a tag. Do not run the workflow.

### S2: Phase 1

Order: 1.2 (pure table, no wiring), 1.1 (store), 1.3 (relaunch), 1.4 (docs).

- **1.2** New pure module `src-tauri/src/modules/agent_resume.rs`: `fn resume_argv(agent: AgentName, session_id: &str) -> Option<Vec<String>>`. `AgentName` already exists in `terax-control-protocol` (`hook/`). Validate the id: non-empty, at most 256 bytes, only `[A-Za-z0-9._:-]`. Cover every agent `AgentName` lists; an agent with no known resume command returns `None`. Check each agent's real resume flag against its `--help` or docs before writing it; do not guess.
- **1.1** The hook path: `terax-control-protocol/src/hook/mod.rs` (`HookFacts.session_id`) → `src-tauri/src/modules/agent_events.rs`. Store `{agent, sessionId}` on the leaf with the existing `spaces_apply` ops (`spaces/ops.rs`, `SetLeaf`/`Patch`); the leaf type is in `src/modules/spaces/lib/serialize.ts:18-52` and its Rust mirror in `spaces/mod.rs`. A new optional leaf field is an on-disk format change the plan states, so it is allowed; an old file without it must load unchanged (test that). Clear the field on the hook kind that ends a session.
- **1.3** Restore: where a leaf whose `ptyInstance` does not match spawns a fresh shell (`serialize.ts:291-296`, `spaces/mod.rs:787`). The resume line is written by Rust after the shell's first prompt mark (the shell integration emits one; find it in `pty/agent_detect.rs` / `pty/facts.rs`), never by a timer. Exactly once per restore; the stored session is cleared as the line is written so a crash loop cannot replay it. Setting `terminal.resumeAgents`, default on; find how settings reach Rust before adding one.
- **1.4** `docs/` page on what survives a restart; CHANGELOG under the current version; a learning.

Done when (in Terax Dev, `pnpm dev:app`, only under the rules in `agent-prompt.md`; otherwise this goes into the report for the user): start Claude Code in two panes, quit Terax Dev, start it, and both panes are back in their conversations. Then the same through a browser on the dev server's `/app`. Record exactly what you ran and saw in the report. If you could not run the app, write the steps under "For the user to check" and continue with S3; do not mark it verified.

### S3: Phase 2

This is a move, not a rewrite. Behaviour must not change, so the existing tests are the safety net: they pass before and after every commit.

Order: 2.1, 2.3, 2.2, 2.4.

- **2.1** Introduce `trait PtyEvents` in `pty/` and thread it through `session::spawn` and the reader (`session.rs:395-440`). The app's impl wraps `AppHandle`. One commit, no file moves.
- **2.3** `shell_init` takes the control address and token as arguments (`shell_init.rs:220-234`).
- **2.2** Create `src-tauri/crates/terax-pty-core` and move the files `plan.md` lists with `git mv`, one commit per coherent group if a single commit would be unreviewable (engine first, platform pieces second). Re-export from `modules/pty` so callers change as little as possible. Add the "no tauri in the tree" check as a test or a CI step.
- **2.4** `terax-agent/src/pty.rs` spawns through `terax-pty-core`; delete its copy of the shell integration. Scripts written to a server keep Unix line ends (see the 2026-11-24 learning). `terax-agent/tests/contract.rs` passes unchanged. Rebuild the musl agents with `pnpm build:agent` and check their size against the 5 MB limit.

Watch for: `#[cfg(all(test, unix))]` on the PTY tests (Windows CI does not run them; keep any Windows-only code compiling with `cargo check --target x86_64-pc-windows-gnu` only if that target is already installed, otherwise say it was not checked); the ConPTY lock and the Job object move with the engine; `da_filter` and `agent_detect` run on the reader thread and must stay there.

Done when: all suites green, the size gate holds, and in Terax Dev: open, type, resize, split, close, reload `/app`, and one server terminal over SSH if a host is configured (else say it was not checked).

### S4: design notes

- Read upstream's 0.10 work on PTY lifetime and Rust-side state without merging it. Upstream is `https://github.com/crynta/terax-ai`; its migration branch is `migration-v0.10`. This working copy has no `upstream` remote configured, only remote-tracking refs `upstream/main` and `upstream/migration-v0.10` that may be stale, so refresh them first: `git fetch https://github.com/crynta/terax-ai main:refs/remotes/upstream/main migration-v0.10:refs/remotes/upstream/migration-v0.10`. Read with `git show` and `git diff`. Never merge, rebase or check it out here.
- `phase-3-design.md`: every v5 message with its fields, the capability names, the attach sequence (snapshot then live, with credit), what the host keeps for an exited shell, the size-controller rules, and the fixtures that freeze the wire format.
- `phase-4-design.md`: process start per OS (systemd transient unit, launchd, Windows detached), socket path and permissions, the copy-out and prune rules, the scrubbed environment, the control endpoint's move, removal, and a scripted check per OS.
- Each note follows the format of `2026-12-03-independent-terminals/phase-3-design.md`: Status, Types and commands, Events, What gets deleted, a table of replacement tests, Risks.

Then write the report (below) and stop.

## Park and ask

- Before adding any dependency, to any crate.
- Before changing the on-disk format beyond the one leaf field Phase 1 states.
- Before changing a web-remote security rule.
- When a size limit is broken and the cause is not something you added by mistake.
- When `plan.md` and the code disagree.
- When a check needs the user's machine state to change (closing the installed Terax, restarting `terax-remote`): never do it yourself; it goes under "For the user to check".

## The round report

The reviewer cannot see your conversation, only the repository. So the round ends with `docs/superpowers/plans/2026-12-10-terminal-host/round-1-report.md`, in English, committed and pushed as the last commit:

- **Summary:** three to five lines on what now works and what does not.
- **Commits:** hash and one line each, grouped by step.
- **Tasks:** every task of S1 to S4 as done, parked or skipped, with the reason for the last two.
- **Checks:** each command run at the end of each step and its result; any test you added, by name.
- **Sizes:** the three binaries and both musl agents, in bytes, against their limits.
- **Checked in the real app:** what you ran and what you saw. Empty if nothing.
- **For the user to check:** numbered steps a person can follow in the app, each with the expected result.
- **Parked questions:** each with its options and your recommendation.
- **Deviations:** anything done differently from `plan.md` or this file, and why.
- **Not checked:** platforms, paths or cases no test and no run covered (Windows, macOS, SSH servers, …).

Also update the **Status** line of `plan.md` in that commit. Then tell the user, in Indonesian and in a few lines, that round 1 is finished and where the report is. Do nothing after that.

## If something goes wrong

- A commit that breaks a suite is fixed forward with a new commit, never by rewriting pushed history.
- Phase 2 can be abandoned at any commit boundary: each commit leaves the app working.
- Nothing in this run touches the installed binaries or the running services, so there is nothing to roll back outside git.
