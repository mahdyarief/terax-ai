# Task: round 2 of the Terax "terminal host" plan

You are continuing work in `/home/dy/code/terax-ai` (Linux), branch **`dydev`** of the fork `mahdyarief/terax-ai`. You are the only agent in this tree. The user writes in Indonesian; reply in Indonesian. Code, commits and docs are in English.

Round 1 is closed and reviewed (last commit `3d62691e`). This file starts round 2. Where it disagrees with `agent-prompt.md` or `execution.md` about *which steps to run* or *where to stop*, this file wins. Everything else in those two files still applies unchanged: the hard rules, "Ask before", "How to work", "Verification", the per-task loop, the checks table, the size gate, "Park and ask".

## Read first, in this order

1. `docs/superpowers/plans/2026-12-10-terminal-host/plan.md` (Phases 2 to 5, "One app, one install", "Size budget").
2. `agent-prompt.md` and `execution.md` in the same folder (rules and checks).
3. `round-1-report.md` including "Fixes after review", and `round-1-fixes.md`.
4. `phase-3-design.md` and `phase-4-design.md`. **Both are approved as written.** Build what they say. Where the code forces a difference, do the smallest thing that keeps their intent and write it under "Deviations".
5. The learnings dated 2026-12-03 to 2026-12-10 on shells, views, sessions and the host (`trail ask "<task>" --source` puts them first).

## What round 2 builds

Shells that survive a restart or an update of the app when the setting `terminal.host` is on. The setting is **off by default** and the in-process path stays forever as the fallback. With the setting off, nothing a user can see may change.

| Step | Work | Ends with |
|---|---|---|
| R0 | Finish Phase 2: Tasks 2.2, 2.3, 2.4 | the engine is the crate `terax-pty-core`; pushed |
| R1 | Phase 3: host protocol v5, Tasks 3.1 to 3.5 | pushed |
| R2 | Phase 4: the host process, Tasks 4.1 to 4.8 | pushed |
| R3 | Phase 5: the app as a client, Tasks 5.1 to 5.4 and 5.6 | pushed |
| End | `round-2-report.md`, commit, push | **full stop** |

Keep going between steps, exactly as in round 1: automated checks green at every task, the full suites and the size gate at the end of every step, questions and real-app checks written into the report instead of waited on.

**Stop after the report.** Do not start Phase 6, 7 or 8 or Track B.2 to B.4, even with everything green.

### R0: the decision that was parked

Parked question 1 of round 1 is answered: **Option A.**

- `terax-pty-core` defines a small sink trait (the three calls `session.rs` makes on `Hub`: register, unregister, wake). `hub.rs` stays in the app and implements it, held as `Arc<dyn …>` the way `PtyEvents` is.
- `PresentationClass`, `IMMEDIATE_BYTES` and the attachment types (`AttachToken`, `Attachment`, `LeaseEpoch`) move into the crate; the app re-exports them so its callers do not change.
- `ShellControlEnv` moves with `shell_init`. For `WorkspaceEnv` and anything else the engine still reaches into the app for, pass what the engine needs as plain inputs. If that is not a small change, park it with options; do not move the workspace module into the crate.
- No behaviour change, no new dependency, no Tauri type and no async runtime in the crate. Every commit leaves the app working.

### Tasks that are not part of this round

- **Task 3.6** (compatibility against the previous release's host): no release with a host exists yet. Leave the box unticked and say so.
- **Task 5.5** (Windows) and every macOS- or Windows-only part of Phase 4 (launchd job, `CreateProcess` flags, named pipe, the two extra agent build targets, the NSIS hook): this machine cannot build or run them. Write the platform-free logic with tests and keep the OS-specific code behind `cfg`, but mark each such task **"written, not built, not run"** and leave its box unticked. Never report it as done. Do not install a toolchain or target to get further; ask in the report.
- **The two musl agents** must be rebuilt and measured now that `terax-agent` changes. If the tools for `pnpm build:agent` are already on this machine, do it. If not, do not install them: say so under "Not checked".

## Safety on this machine (in addition to the hard rules)

The user's installed Terax and `terax-remote` are running, possibly with this session inside them. A host process is new and long-lived by design, so:

- **Never start a host that the installed Terax could find.** Every host you start uses a socket path, lock file and data dir inside a temp dir you created, or Terax Dev's own identifier. Never the installed app's data dir or runtime dir.
- **Never leave a host running.** Tests stop the hosts they start. Before the report, list host processes by their exact binary path and confirm none of yours is left; stop only your own, by PID. `pkill` and `killall` stay forbidden.
- **Transient units.** A test that uses `systemd-run --user` gives its unit a unique name and stops that unit itself. `systemctl` on `terax-remote`, or on any unit you did not create, stays forbidden.
- **Never copy a build into `~/.local/bin`**, and never switch `terminal.host` on in the installed app's settings.
- **`umask`.** Run cargo tests as `(umask 022; systemd-run … cargo test …)`. This shell's umask is `0077`, which fails one git worktree test that has nothing to do with this work.

## What needs extra care

- **The socket is full shell access.** Mode `0600`, peer uid checked, no TCP. A test proves a wrong-uid or wrong-mode case is refused where that can be tested.
- **Task 4.4 moves the control endpoint.** Per-pane tokens and hook routing are a security boundary. Keep every existing check, add no new way in, and list exactly what changed under "Deviations" for review. The web remote's rules (pairing, grants, Host/Origin, CSP, `web_remote/app/policy.rs`) do not change in this round.
- **Stored agent sessions (round 1).** A hosted shell that survives a restart must not also get a resume line typed into it: a leaf that is re-attached resumes nothing. A test covers it.
- **Sequence numbers** are the one decision that cannot be changed later (`phase-3-design.md`, "Risks"). The fixtures that freeze the wire format land in the same commit as the messages.
- **Memory.** Measure idle and ten-shell memory of the host once in R2 and put the numbers in the report.
- **Size.** Limits are unchanged: `terax` at most 21,122,192 bytes, `terax-agent` at most 5,242,880 (each musl agent too), `terax-cli` 514,704 ± 10 KB. After round 1: 20,615,224 / 3,481,152 / 514,704.

## What you hand over

`docs/superpowers/plans/2026-12-10-terminal-host/round-2-report.md`, with the sections under "The round report" in `execution.md`, plus:

- **Memory:** the host's idle and ten-shell numbers.
- **Leftovers:** proof that no host process or transient unit of yours is still running.
- **For the user to check**, at least: with `terminal.host` on in Terax Dev, open three shells with a running command each, quit and reopen the app, and see the same shells with their output; the same with the setting off (plain restore, as today); the host unreachable (fallback, one message, a working terminal); Settings shows the host row and "Stop all" works.

Update the **Status** line of `plan.md` in the same commit, commit this prompt file with your first commit, push, tell the user in Indonesian in a few lines that round 2 is finished and where the report is, and do nothing after that.

"Done" means the task's test exists and passes and its box is ticked. "Verified in the app" means you ran it and saw it. Anything else is "parked", "written, not built, not run", "skipped" or "not checked", with the reason.
