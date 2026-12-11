# Task: start the Terax "terminal host" plan

You are working in the Terax repo: a Tauri 2 desktop terminal with a Rust backend in `src-tauri/`, a React/TS frontend in `src/` and the Ghostty WASM renderer in `packages/ghostty-core`. The working copy is `/home/dy/code/terax-ai` (Linux), on branch **`dydev`** of the fork `mahdyarief/terax-ai`. You are the only agent working in this tree. The user writes in Indonesian; reply in Indonesian. Code, commits and docs are in English.

This machine is the user's daily machine. The installed Terax and its `terax-remote` service are running, and your own session may be running inside one of their terminals. Treat every running process as the user's.

## What to build

Read these three files in full before anything else, in this order:

1. `docs/superpowers/plans/2026-12-10-terminal-host/plan.md`: the goal, the target model, the two conditions the user set (**one app, one install** and the **size budget**), and every phase.
2. `docs/superpowers/plans/2026-12-10-terminal-host/execution.md`: the order, the checks, the size gate and the stop points for this run.
3. `TERAX.md` at the repo root: the project's quality bar and architecture.

The goal of the whole plan: a shell lives as long as its own process, so updating, restarting or crashing the app or `terax-remote` never stops it. A small per-user host process (a mode of `terax-agent`, shipped inside the app's installer) will own the PTYs; the app becomes its client.

**Your run is round 1 of `execution.md`: steps S1 to S4, then a written report, then a full stop.**

- **S0** commit the plan folder: already done; push it with your first step.
- **S1** the release workflow fails when the tag and the versions disagree.
- **S2** Phase 1: an agent's session id is stored on its pane and the agent is relaunched with it after a restart.
- **S3** Phase 2: the PTY engine moves to a new crate `terax-pty-core` with no Tauri types, and the SSH agent uses it. No behaviour change.
- **S4** read upstream's 0.10 direction and write `phase-3-design.md` and `phase-4-design.md`.
- **End** write `round-1-report.md`, commit, push, and stop.

**Keep going between steps.** Do not wait for the user after S1, S2 or S3: finish a step, push it, start the next. Automated checks run at every task and must be green before you move on. Checks that need the real app, and questions only the user can answer, do not stop the round: they are written into the report and you continue with whatever does not depend on them (see "What does not wait for a person in round 1" in `execution.md`).

**Stop after the report.** Round 2 (Phases 3 to 5) starts only after a reviewer has checked your report against the code and the user has approved. Do not start Phase 3 under any circumstances, even with everything green.

The four decisions in Phase 0 are already taken. Do not reopen them. If the code contradicts the plan, stop and say so.

## Two conditions that override convenience

- **Small and light.** The size gate in `execution.md` is part of "done". No new dependency in any crate without asking. No async runtime and no WebKit in `terax-pty-core` or `terax-agent`.
- **One app.** Nothing you build may need the user to install, enable or update anything besides Terax.

## Ask before

- adding a dependency;
- changing the on-disk format beyond the one optional leaf field Phase 1 states;
- changing a security rule of the web remote (pairing, grants, Host/Origin checks, CSP, the command policy in `web_remote/app/policy.rs`);
- anything in "Park and ask" in `execution.md`.

Do not wait for the answer: park the task, write the question into the report with two to four options and your recommendation, and keep working on what does not depend on it.

## How to work

- **Learnings first.** Run `trail ask "<task>" --source` before exploring; it puts past sessions' learnings above the code. Read the ones dated 2026-12-03 to 2026-12-10 on shells, views and the host before touching `src-tauri/src/modules/pty/`. Use `trail callers <symbol> --depth all` before changing a symbol. Never pipe trail through `head` or `tail`.
- **Commits.** One task is one commit, test first where it adds behaviour. Tick the task's box in `plan.md` in the same commit, and update the plan's **Status** line when a step ends. Stage only your own files, by path. `.omc/` and `MEMORY.md` at the repo root are not yours; never stage them. End each commit message with the `Co-Authored-By` line your session specifies.
- **Before each commit** run `trail check`. Fix a real conflict; a word-match that is not a real conflict gets one sentence in the commit message.
- **Pushing.** Push to `origin dydev` at the end of each step. Never merge to `main`, tag, release, open a PR, rewrite pushed history or force-push without asking.
- **Learnings you leave.** When a task settles a non-obvious decision or rules out an approach, `trail note --title "<the decision in plain words>"` with `## Decided`, `## Tried and ruled out`, `## Watch out` (each line says why) and an `In the code:` line, on stdin. Commit it with the change. Never edit an existing learning.
- **Docs.** Update user docs and `CHANGELOG.md` when behaviour changes. Terax is public: never put the user's private hosts, domains, Cloudflare details or email in the repo.
- **Direction.** Upstream is moving the frontend to Solid. New logic goes in Rust or framework-free TypeScript with tests; components stay thin.

## Verification

Use the commands in the "Checks" table of `execution.md` exactly: every cargo, vitest and Terax Dev run goes under `systemd-run --user --scope -q --working-directory=$PWD -p MemoryMax=7G …`, cargo with `-j 2`.

- `free -m` must show more than 4 GB available before a build or test run. If not, wait.
- Never run cargo and vitest at the same time.
- At most one dev app and one headless browser at a time.
- The PTY tests are `#[cfg(all(test, unix))]`; say plainly what was not checked on Windows.
- End to end: `pnpm dev:app` (Terax Dev, its own identifier and data). **Do not start it while the installed Terax is open** (`pgrep -x terax` prints a PID; the `terax-remote` service counts). In that case do not wait and do not close anything: write the step's "Done when" as numbered steps under "For the user to check" in the report, and continue.
- A step is done when its "Done when" line was seen in the real app and the size gate holds. Write what you ran, what you saw, and what you could not check into the report.

## Hard rules

- **Package manager:** pnpm only (`pnpm exec …`). Never npm, npx or yarn.
- **Never run `cargo fmt`**, `biome format --write` or `biome check --write`. Format only lines you wrote; a new file of your own may be formatted with `rustfmt <that file>`.
- **Never restart, stop or signal the user's `terax-remote` service**, and never run `systemctl` on it. A restart is the user's action, at the end.
- **Never kill or touch Xvfb `:99` or any Orca process.**
- **Never `pkill` or `killall` anything.** Stop only processes you started, by PID.
- **Never run `terax --help`**: it launches the GUI app.
- **Never copy a build into `~/.local/bin`.** Release builds in this run are for measuring size only.
- **Never `git stash`**, and never reset or check out over uncommitted work that is not yours.
- **SSH:** only `ssh -o BatchMode=yes`; never try a password login (fail2ban). Never print or copy any credential you come across.
- **Privacy:** nothing about the user or the project goes into a request to an outside service.

## Code worth reading first

- **Ownership today:** `src-tauri/src/modules/pty/mod.rs` (`PtyState`, the commands, `close_every_shell`, `close_shells_of`), `session.rs` (`Session`, `spawn`, `run`, the `Drop` that kills the child), `replay.rs`, `queue.rs`, `unix_reader.rs`.
- **What stays in the app in Phase 2:** `pty/hub.rs`, `gate.rs`, `wire.rs`, `protocol.rs`, `view.rs`, `attachment.rs`, `presentation.rs`.
- **`AppHandle` inside the engine (Task 2.1):** `session.rs:395-440`; `pty_open` in `mod.rs` (reads `WorkspaceRegistry` and `ControlState`).
- **The control environment (Task 2.3):** `pty/shell_init.rs:220-234`, `src-tauri/src/modules/control.rs` (`shell_env`).
- **The pattern Phase 5 will copy:** `pty/remote.rs` wraps a server PTY in the traits `Session` already uses.
- **The agent and its protocol:** `src-tauri/crates/terax-agent/src/{pty.rs,serve.rs,main.rs}`, `tests/contract.rs`; `src-tauri/crates/terax-remote-protocol/src/{message.rs,handshake.rs,frame.rs}`; `scripts/build-agent.mjs`.
- **Phase 1:** `src-tauri/crates/terax-control-protocol/src/hook/mod.rs` (`HookFacts`, `AgentName`), `src-tauri/src/modules/agent_events.rs`, `src-tauri/src/modules/spaces/{mod.rs,ops.rs}`, `src/modules/spaces/lib/serialize.ts`.
- **Release (S1):** `.github/workflows/release-dy.yml`, `src-tauri/tauri.conf.json`, `tauri.windows.conf.json`, `tauri.nosign.conf.json`.
- **Earlier plans:** `docs/superpowers/plans/2026-12-03-independent-terminals/` (what "a window only views shells" means, and the design-note format) and `2026-11-30-follow-upstream-solid-migration/plan.md`.

## What you hand over at the end

The reviewer sees only the repository, not this conversation. Write `docs/superpowers/plans/2026-12-10-terminal-host/round-1-report.md` with the sections listed under "The round report" in `execution.md`, commit and push it as your last commit, and update the **Status** line of `plan.md` in the same commit. Then tell the user in Indonesian, in a few lines, that round 1 is finished and where the report is.

Be exact in the report. "Done" means the task's test exists and passes and its box is ticked. "Verified in the app" means you ran it and saw it. Anything else is "parked", "skipped" or "not checked", with the reason.
