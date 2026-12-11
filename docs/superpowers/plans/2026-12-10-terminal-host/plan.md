# Terminal host: shells outlive every restart and update of Terax

> **For agentic workers:** implement phase by phase, task by task. Each task is one commit on `dydev`, test first where it adds behaviour. Steps use checkbox (`- [ ]`) syntax for tracking. Never restart a running `terax-remote` mid-work. Never run a dev build while the installed Terax is open. A phase marked "design note first" gets its own `phase-N-design.md` in this folder, approved by the user, before any code.

**Goal:** A shell lives as long as its own process does. Updating, restarting or crashing the desktop app or the `terax --remote-serve` service never stops it. The desktop app, the browser `/app` and the monitor become clients of one small per-user process, the terminal host, which owns the PTYs, their history and their ids. Everything a later feature needs (shells that survive an SSH drop, several viewers of one shell, agent orchestration) builds on that one process boundary.

**Status (2026-12-10, round 2, finished — R0 to R3):** the PTY engine is the crate `terax-pty-core` (Tasks 2.2 to 2.4 in), with the app and `terax-agent` both on it (Option A: a sink trait in the crate, `hub.rs` in the app), and the agent's duplicate shell integration is gone. Phase 3 (protocol v5) and Phase 4 (the host process) are in and pushed. Phase 5 is in behind `terminal.host`, which is off by default: the app wraps a host PTY in the session it already had, records the host's instance so saved leaves view their shells, attaches at boot, detaches on quit, says a failed host once and keeps terminals in-process, and Settings shows the host as part of Terax with a "Stop all" and the host's unnamed shells. Task 3.6 stays open (no previous release has a host), and Task 5.5 (Windows) is **not started**: the host socket is Unix-only, and no named pipe or ConPTY host exists. Tasks 4.5 and 4.7 are done for Linux only — `scripts/build-agent.mjs` still builds only the two Linux musl agents, and no `.deb` `prerm` or NSIS host hook is in the tree (the host's idle rule covers an uninstall that leaves no hook). The review fix: closing main's window reaped its shells as an app shutdown before `RunEvent::Exit` could detach, so quitting closed hosted shells; that path now detaches them (`closing_mains_window_detaches_a_hosted_shell_instead_of_ending_it`). Size gate at the end of round 2, rebuilt after the review fix: `terax` 20,851,872 bytes (round 1: 20,614,200; baseline 20,597,816, limit 21,122,192), `terax-agent` 3,777,224 (limit 5,242,880), `terax-cli` 514,704 (unchanged). Full suite after the fix: 1793 passed, 0 failed. Memory of a host with no shells: 3,708 KB RSS; with ten: 6,064 KB. The two musl agents were not rebuilt: their Rust targets are not installed on this machine. The app checks are for the user: the installed `terax --remote-serve` was running, so no dev build was started. Report: `round-2-report.md`.

**This reverses an earlier constraint.** `2026-11-16-pty-single-state-handoff.md` listed "No daemon, detached OS process … or survival across application update/restart." That plan is superseded (its `handoff.rs` is gone) and the user asked on 2026-12-10 for exactly this survival, so the constraint is dropped on purpose.

## Why restarts kill shells today

| What | Where | Consequence |
|---|---|---|
| The PTY master, the child, the reader/writer/waiter threads and the 8 MiB replay log belong to `Session`, held by `PtyState` in the Tauri process | `src-tauri/src/modules/pty/session.rs:63-100`, `pty/mod.rs:103-128` | The process exiting closes every master; `RunEvent::Exit` also kills on purpose (`lib.rs:768-775`). |
| The desktop app and `terax --remote-serve` are the same binary run twice, each with its own `PtyState` | `web_remote/mod.rs:166-172` | Two disjoint sets of shells. Restarting the service to deploy a build kills every shell the phone or `/app` was using. |
| Ids and the instance id are per process; a saved leaf is viewed again only when `ptyInstance` matches this run | `src/modules/spaces/lib/serialize.ts:291-296`, `spaces/mod.rs:787` | After any restart every pane spawns a fresh shell in its saved cwd. |
| The per-pane control address and token are baked into the shell's environment at spawn and point at this run's TCP port | `pty/shell_init.rs:220-234`, `control.rs:220,385` | Even if a shell did survive, its agent hooks would call a dead port. |
| An agent's session id reaches the frontend and stops there | `agent_events.rs:23,50`, `src/modules/agents/model/types.ts:70,133` | Nothing on disk can relaunch `claude --resume <id>` after a restart. |
| The SSH agent keeps its PTYs in a local of `serve()` and closes them when stdin ends | `src-tauri/crates/terax-agent/src/serve.rs:118,141` | A dropped SSH connection kills the server's shells; Retry opens a new one. |

`2026-12-03-independent-terminals` already made every window a view of shells the process owns. This plan moves that ownership one step further out, from the app process to a process that has no reason to restart.

## What herdr does (studied 2026-12-10, by reading its code)

- A headless server owns the PTYs; the UI is a client over a socket. Closing the client or losing SSH does nothing to the shells.
- A plain update replaces the binary on disk; the old server keeps running until stopped. An opt-in, Unix-only handoff passes each PTY master fd to the new server over `SCM_RIGHTS`, so shells survive the server's own update. Windows has no handoff.
- After a real stop, only the layout comes back, plus agent sessions relaunched from a stored id (`claude --resume <id>`).
- Each tab has one size controller: the client that last interacted. Others display that size.
- Remote machines run their own server; the local client attaches to it through ssh.

Borrowed here: the process split, fd handoff for the host's own update, resume by stored session id, the size-controller rule, and the remote host. Not borrowed: server-side rendering of cell frames (Ghostty in the page wants raw bytes) and screen-scraped agent status (kept as a later, optional track).

## Target model

- **`terax-host`** is one process per user per machine. It owns: every PTY master and child, the reader/writer/waiter threads, the replay log, PTY ids and the instance id, the terminal facts (title, cwd, agent state), the reply filter for colour queries, and the control endpoint that shells and hooks talk to.
- **Clients** are the desktop app, `terax --remote-serve`, and later `terax-cli`. They connect over a Unix socket (`$XDG_RUNTIME_DIR/terax/host.sock`, mode 0600, peer uid checked) or a Windows named pipe restricted to the user. A client can list shells, attach from a sequence number, write, resize, close, and detach.
- **A client going away is a detach.** Shells keep running, output keeps filling the replay log, exit codes are kept for shells that end with nobody attached.
- **The app keeps its webview-facing half unchanged:** the hub, the `terax-pty://` long-poll stream, the lease (token + epoch), the gate. An app-side `Session` becomes a mirror fed by the host instead of by a local PTY. Webviews and the browser cannot tell the difference.
- **A shell ends only** when its process exits, its tab is closed on purpose, the user picks "Quit and stop all terminals", or the host stops. Closing the app's last window detaches.
- **One PTY, one size**, decided in the host: each PTY has one size controller, the client that last sent input or took focus. The monitor never claims it unless Fit is on (the 2026-12-09 rule).
- **Compatibility rule:** the host protocol only grows. New fields are optional, new messages are announced as capabilities, and an app must work with a host one release older. The host is the part that is rarely replaced.
- **The host updates itself by handoff on Unix** (new host receives the master fds and the per-PTY state, old host exits). On Windows, and whenever a handoff is refused, the old host keeps serving until it has no shells or the user restarts it.

Where the code lives:

| Piece | Today | Target |
|---|---|---|
| PTY engine (spawn, threads, queue, replay, facts, reply filter, shell integration) | `src-tauri/src/modules/pty/*`, takes `AppHandle` | new crate `src-tauri/crates/terax-pty-core`, no Tauri types |
| Wire protocol | `terax-remote-protocol` v4: open, write, resize, close, credit, data, exit | same crate, v5 adds list, attach, snapshot, detach, facts, size control |
| Host process | none | `terax-agent host` (the agent crate grows a mode; one binary serves a server over ssh stdio and this machine over a socket) |
| App side | `Session` owns a local PTY, or wraps a server PTY (`pty/remote.rs`) | `Session` wraps a host PTY the same way `remote.rs` wraps a server's |

Reusing `terax-agent` and `terax-remote-protocol` is the main shortcut: framing, handshake, capabilities, credit windows and PTY verbs exist and are tested, and `serve()` already takes any `Read`/`Write`.

## One app, one install (the user's second condition)

The user installs Terax and nothing else. There is no separate daemon package, no service to enable, no second updater. The host travels inside the app's installer and the app starts it when it needs it. Reviewing the plan against that turned up five things the first draft got wrong or left out:

| Finding | Why it matters | Change |
|---|---|---|
| A host that runs from inside the app's install cannot outlive the app everywhere. An AppImage is a mount that goes away when the app exits; on Windows a running `.exe` is locked, so the installer could not replace it and an update would have to kill the host. | The whole point is surviving an update. | The app copies the host out to a private per-version folder in its data dir and runs it from there (Task 4.5). Nothing runs from the install location. |
| On Linux no new file is needed. Every installer already carries the static `terax-agent-x86_64-linux-musl` and `-aarch64-linux-musl` for servers (`tauri.nosign.conf.json:5-7`). | Zero installer growth on Linux. | The Linux host is that same bundled file. Only macOS and Windows gain a native agent. |
| Making the host a mode of the app binary itself would be literally one binary, but it loads WebKit's libraries to do nothing with them and is the file every update replaces. | Heavier at idle, and the Windows lock again. | Rejected; recorded under Decision 0.1. |
| A host started from an AppImage inherits its environment (`LD_LIBRARY_PATH`, `APPDIR`, …), which would leak into every shell for as long as the host lives. | Shells would break after the AppImage that started them is gone. | The host starts with a scrubbed environment (Task 4.6). |
| If the host cannot start (copy refused, endpoint protection blocks a binary in the data dir, no runtime dir), the app must still give a terminal. | One app has to work with no setup. | The in-process engine stays as a permanent fallback, not only as a soak-period flag (Task 5.4). It is the same crate, so it costs no size. |

What "one app" means for the user, checked per phase:

- Installing, updating and removing Terax are the only actions. The host is never installed, enabled or updated by hand.
- Uninstalling stops the host and removes its copies (Task 4.7).
- Settings shows the host as part of Terax ("Background terminals: on, 3 running"), with one switch to turn it off.

## Size budget (the user's condition)

The host exists to be small, and nothing here may make Terax heavier to install or to run. Measured on 2026-12-10, Linux x86_64, release profile (`opt-level = "s"`, fat LTO, stripped):

| Binary | Today | Budget |
|---|---|---|
| `terax` (the app) | 20.6 MB | no growth beyond 0.5 MB across the whole plan; Phase 2 should shrink it or leave it equal |
| `terax-agent` (becomes the host) | 3.5 MB | at most 5 MB with host mode |
| `terax-cli` | 0.5 MB | unchanged |
| Linux installers | carry both musl agents already | no new file |
| macOS and Windows installers | carry both musl agents already | one native agent more, at most 5 MB |
| Host copies in the data dir | none | one per installed version in use, at most 5 MB each, pruned when no host runs from them |

Rules that keep it that way:

- **No new dependency** for the host, the protocol or the engine without asking. The host uses threads and blocking sockets like the agent does today: no async runtime, no WebKit, no TLS.
- **One binary, two roles.** The host is a mode of `terax-agent`, the file installers already carry for servers, so Linux gains nothing and macOS and Windows gain one small file, not a second engine.
- **Idle cost.** A host with no shells stays under 10 MB of memory and uses no CPU (blocking waits, no polling timers). Each shell costs its replay log (up to 8 MiB, allocated as it fills) and three parked threads, as today.
- **No double work.** Output is parsed once, in the host; the app-side mirror only forwards bytes.
- **Checked, not hoped.** Each phase's "Done when" includes the three sizes above and, from Phase 4, the idle memory of a host with zero and with ten shells. A phase that breaks the budget is not done.

## Phase 0: decisions (no code)

- [x] **Decision 0.1: the host is `terax-agent host`,** not a new binary and not a mode of the app binary. Why: the app binary is what gets updated; the agent already speaks the protocol and has no WebKit. Alternatives, both rejected: a separate `terax-host` crate (a third shipped binary), and a `--host` mode of the app binary (one file, but it loads WebKit for nothing and is the file updates replace). It ships inside the app's installer; see "One app, one install".
- [x] **Decision 0.2: closing the last window detaches;** "Quit and stop all terminals" is a separate menu item. Alternative: keep today's "quit ends shells" and let only updates and crashes be survivable.
- [x] **Decision 0.3: desktop and `--remote-serve` share one host** and so one set of shells. This needs one writer for `terax-spaces.json` (Phase 6). Alternative: one host per client kind, no shared shells, no Phase 6.
- [x] **Decision 0.4: order against the Solid migration.** Upstream 0.10's Phase 3 is "PTY lifetime independent of any webview" and moves state into Rust. Phases 1 and 2 here are safe under any order (pure Rust, no UI). Recommendation: do Phases 1 and 2 now on `dydev`, and start Phase 3 only after checking upstream's `terax-vt`/`terax-state` shape so the host protocol is written once.

**Done (2026-12-10):** the user accepted all four as recommended, on the condition in Size budget.

## Phase 1: agents resume after a restart (small, ships alone)

Shells still die on restart after this phase; their agents come back.

- [x] **Task 1.1: keep the session id.** When a hook reports `HookFacts.session_id` for a pane (`terax-control-protocol/src/hook/mod.rs:134`), write `{agent, sessionId}` on that pane's leaf through `spaces_apply` (`SetLeaf`/`Patch`). Clear it when the agent's session ends.
  - Test (Rust, `spaces/ops.rs` tests): a hook event for pane P stores the id on P's leaf and nowhere else; a session-end clears it.
- [x] **Task 1.2: a resume command per agent.** A pure Rust table `agent → argv` (`claude --resume <id>`, `codex resume <id>`, …) with the id validated (no shell metacharacters, bounded length), the way herdr's `agent_resume.rs` does.
  - Test (Rust): known agents give the expected argv; an id with a quote or a newline is refused.
- [x] **Task 1.3: relaunch on restore.** When a leaf with a stored session spawns a fresh shell at boot (its `ptyInstance` no longer matches), type the resume command into the new shell once it reports a prompt. Setting `terminal.resumeAgents`, default on.
  - Test (Rust, `pty` tests on Unix): a restored leaf with a session writes exactly one resume line; with the setting off it writes none.
- [x] **Task 1.4: docs and learning.** `docs/` on restart behaviour; CHANGELOG; a trail learning.

**Done when:** quit Terax with Claude Code running in two panes, start it again, and both panes are back in their conversations.
**Verified in the app:** desktop, and `/app` after a `terax-remote` restart.

## Phase 2: the PTY engine leaves Tauri (`terax-pty-core`)

No behaviour change. This is the foundation every later phase stands on, and it matches upstream's direction.

- [x] **Task 2.1: an events trait instead of `AppHandle`.** `session::spawn` and the reader thread emit agent signals, notifications and fact changes through `trait PtyEvents: Send + Sync` (`session.rs:395-440`). The Tauri app implements it with `AppHandle::emit`.
  - Test (Rust): the existing `pty` tests pass with a recording `PtyEvents`.
- [x] **Task 2.2: move the engine.** `session.rs`, `queue.rs`, `replay.rs`, `output.rs`, `unix_reader.rs`, `da_filter.rs`, `agent_detect.rs`, `facts.rs`, `shell_init.rs`, `foreground.rs`, `terminal_colors.rs`, `wake.rs` go to `src-tauri/crates/terax-pty-core`. The Windows ConPTY lock and the Job object go with them. `hub.rs`, `gate.rs`, `wire.rs`, `protocol.rs`, `view.rs`, `attachment.rs`, `presentation.rs` and the commands stay in the app: they are the webview-facing half.
  - Test: `cargo test -p terax-pty-core` on Linux; the crate has no `tauri` in its tree (`cargo tree -p terax-pty-core | grep tauri` is empty, asserted in a test or CI step).
- [x] **Task 2.3: the control environment is an input.** `shell_init` takes the control address and token as parameters instead of reading `ControlState`.
- [x] **Task 2.4: the agent uses the engine.** `terax-agent/src/pty.rs` spawns through `terax-pty-core`, dropping its own copy of the shell integration.
  - Test: `terax-agent/tests/contract.rs` passes unchanged.

**Done when:** the app and the SSH agent both run on `terax-pty-core`, all tests green, no user-visible change.
**Verified in the app:** open, type, resize, split, close, reload `/app`, a server terminal over SSH.
**Deletes:** the agent's duplicate shell-integration code.

## Phase 3: host protocol v5 (design note first)

- [x] **Task 3.1: sessions outlive a connection.** `Ptys` in `terax-agent` becomes process-wide in host mode; the end of a connection detaches instead of `close_all` (`serve.rs:141`). Stdio mode (ssh) keeps today's behaviour until Phase 8.
- [x] **Task 3.2: the host keeps the replay log** (`ReplayLog`, 8 MiB / 65 536 events per PTY) and the exit code of a shell that ended while detached.
- [x] **Task 3.3: new messages,** each behind a capability (`host.v1`): `PtyList` (id, size, cwd, title, agent, exited), `PtyAttach{id, after_seq}` → `PtySnapshot` then the live stream with the existing credit window, `PtyDetach`, `PtyFacts` (pushed on change), `PtyClaimSize`.
  - Test (Rust, `terax-remote-protocol`): frozen fixtures for every v5 message; a v4 peer is refused with a clear message, a v5 peer with unknown optional fields is accepted.
- [x] **Task 3.4: ids belong to the host.** The host mints PTY ids and one `instance_id` that lasts as long as the host. Saved leaves keep working because `ptyInstance` now names the host's run.
- [x] **Task 3.5: one size controller per PTY.** A resize from a client that is not the controller is ignored unless it carries a claim; input or focus claims. Port of herdr's `client_views.rs:647-734` rule.
  - Test (Rust): two clients of different sizes; the second's resize changes nothing until it types.
- [ ] **Task 3.6: compatibility test.** CI runs the previous release's host against the current app's client tests once a previous release exists.

**Done when:** an integration test starts a host, opens a shell, drops the connection, reconnects, lists the shell and receives its missed output and nothing twice.

## Phase 4: the host process (design note first)

- [x] **Task 4.1: `terax-agent host`.** Listens on the socket or pipe, checks the peer, serves many clients at once. Rotating file log.
- [x] **Task 4.2: it must escape the client's lifetime.** A host started by a systemd unit is in that unit's control group and dies with `systemctl restart`. Linux: start it as its own transient user unit (`systemd-run --user`) when systemd is present, else `setsid` with stdio on `/dev/null`. macOS: a one-shot launchd job that forks the host, as herdr does, so it survives the app quitting. Windows: a detached process outside the app's Job object.
  - Test (Linux, scripted): start a host from a transient unit, stop that unit, the host and its shell are still alive.
- [x] **Task 4.3: find or start.** A client connects to the socket; with none it starts the host and waits (bounded). Two clients racing start exactly one host (lock file).
- [x] **Task 4.4: the control endpoint moves to the host.** Shells get the host's address and a per-pane token; hook events reach whichever app is attached and queue (bounded) while none is. `terax-cli` talks to the host.
  - Test (Rust): a hook sent while no app is attached is delivered on the next attach.
- [x] **Task 4.5: ship inside the app, run outside it (Linux only).** Linux uses the bundled static `agents/terax-agent-<arch>-linux-musl`; macOS and Windows add a native `terax-agent` to the bundle resources (`scripts/build-agent.mjs` grows the two targets; the Windows agent gets the ConPTY lock and Job object from `terax-pty-core`). **Not done (2026-12-10):** the copy-out, hash check, atomic replace and prune are in and tested on Linux; `scripts/build-agent.mjs` still builds only `x86_64-linux-musl` and `aarch64-linux-musl`, so no macOS or Windows agent is bundled and no Windows host exists to copy. Before starting a host, the app copies the agent to `<data dir>/host/<version>/` (temp file, fsync, rename; skipped when the copy is already there and its hash matches) and starts that copy. Copies no running host uses are pruned at app start.
  - Test (Rust): the copy is atomic and reused; a corrupt copy is replaced; a version in use is never pruned.
  - Test (scripted, Linux): a host started by an AppImage build is still alive, with its shell, after the AppImage process and its mount are gone.
- [x] **Task 4.6: a clean environment.** The host starts with an allow-listed environment (`HOME`, `USER`, `PATH` without bundle paths, `LANG`/`LC_*`, `XDG_*`, `SHELL`), dropping `APPDIR`, `APPIMAGE`, `LD_LIBRARY_PATH`, `GDK_*`, `GIO_*` and friends, so no shell inherits the launcher's bundle. Each `PtyOpen` carries the environment its client wants on top.
  - Test (Rust): a host started with `LD_LIBRARY_PATH` and `APPDIR` set spawns a shell that has neither.
- [x] **Task 4.7: removal (Linux only).** Uninstall stops the host and deletes `<data dir>/host/`: an NSIS uninstall hook on Windows, a `prerm` script in the `.deb`. macOS (drag to trash) and AppImage (delete the file) have no hook, so a host whose app binary is gone exits once it has no shells and no client for 10 minutes. **Not done (2026-12-10):** no `.deb` `prerm` and no NSIS host hook is in the tree — `installer-hooks.nsh` only writes the Explorer shell verbs. What is in: the idle grace, the `--app` record, and `a_host_whose_app_is_gone_exits_on_the_grace_unless_a_shell_is_live`.
  - Test (Rust): a host that cannot find the app that started it, with no shells and no clients, exits after the grace period; with a shell it stays.
- [x] **Task 4.8: capability, not equality.** On this machine the app checks the host by capability (`host.v1`, …) instead of requiring the agent's version to equal the app's, which is what lets a host from the previous version keep serving after an update. Servers over SSH keep the equality check until Phase 8.

**Done when:** `terax-agent host` runs alone, and a scripted client can open, detach from and reattach to a shell.

## Phase 5: the app becomes a client (behind a flag)

- [x] **Task 5.1: a hosted session backend.** Like `pty/remote.rs` wraps a server PTY, `pty/hosted.rs` wraps a host PTY in the traits `Session` already uses. The app-side replay log is filled from `PtySnapshot` on attach.
- [x] **Task 5.2: boot attaches.** At start the app lists the host's shells and matches saved leaves by `ptyInstance` + `ptyId`; a match is viewed, anything else spawns as today. Host shells no saved layout names are offered in a "Detached terminals" list, never killed silently. (The list is in Settings; see the report's Deviations.)
- [x] **Task 5.3: quit detaches.** `close_every_shell` on `RunEvent::Exit` becomes a detach when hosted; "Quit and stop all terminals" asks the host to stop. (The stop-all action is in the quit prompt; see Deviations.) Main's `Destroyed` hook runs before `RunEvent::Exit` and detaches too, so a quit through the close button keeps hosted shells (see the report's "Fixes after review").
- [x] **Task 5.4: the switch, and a fallback that stays.** Setting `terminal.host` (off, on). When the host cannot be copied, started or reached, the app says so once and opens terminals in-process, exactly as today; it never leaves the user without a shell. The in-process path is permanent, not a soak-period flag: it is the same `terax-pty-core`, so it adds no size. dy-next keeps its own identifier, data dir and socket path.
  - Test (Rust): with a host path that cannot be executed, `pty_open` succeeds in-process and reports the reason once.
- [ ] **Task 5.5: Windows (not started).** Named pipe, ConPTY in the host, command-level tests (the PTY tests are Unix-only). Nothing of this exists yet: on Windows the host module reports its socket unsupported.
- [x] **Task 5.6: Settings shows it as part of Terax.** One row: background terminals on or off, how many are running, the host's version, and "Stop all". No separate install or update action anywhere in the UI.

**Done when:** with the flag on, `pkill`-free restart of the installed app keeps a running `sleep 600; echo done` and shows its output after the restart.
**Verified in the app:** desktop restart, an update install, `systemctl --user restart terax-remote` with a phone watching.

## Phase 6: one host for desktop and remote-serve (design note first)

Only if Decision 0.3 is yes.

- [ ] **Task 6.1: one writer for the store.** `terax-spaces.json` has no lock today and two processes would clobber it. Either the host owns the store and `spaces_apply` becomes a host call (the long-term shape, and upstream's `terax-state` direction), or a file lock plus the existing per-space revs. The design note picks one.
- [ ] **Task 6.2: views across processes.** `view: label` becomes `view: (client, label)`; a space shows in one client at a time, as today.
- [ ] **Task 6.3: single-instance guard** for the desktop app.

**Done when:** a shell opened on the desktop is listed and usable from `/app` served by the service, and the other way round.

## Phase 7: the host updates without dropping shells

- [ ] **Task 7.1: handoff on Unix.** The old host pauses readers, starts `terax-agent host --import <sock> <token>`, sends each master fd over `SCM_RIGHTS` with id, size, modes, facts, replay log and exit state, waits for "ready", then exits without killing children. Any failure before "ready" rolls back.
  - Test (Rust, Unix): a shell running `cat` echoes input typed after the handoff; a refused import leaves the old host serving.
- [ ] **Task 7.2: policy.** The app offers a host update only when the installed host lacks a capability the app needs; otherwise the old host keeps running. On Windows the offer says shells will stop.
- [ ] **Task 7.3: limits written down.** A handed-over child is not the new host's child, so its exit code is unknown; say so in the UI ("ended") rather than inventing 0.

**Done when:** installing a build with a newer host keeps a long-running command alive on Linux and macOS.

## Phase 8: servers get the same

- [ ] **Task 8.1: `terax-agent host` on the server,** started detached on first connect; the ssh stdio process becomes a bridge to its socket.
- [ ] **Task 8.2: reconnect reattaches.** A dropped connection shows "reconnecting" and resumes the same shell from the last sequence number, replacing exit `-1001` + Retry.

**Done when:** pulling the network for 30 s leaves a server shell's command running and its output arrives on reconnect.

## Track B: simpler release output (independent of the phases)

- [ ] **Task B.1: the tag must match the version.** `release-dy.yml` fails when the tag disagrees with `package.json`, `tauri.conf.json`, both `Cargo.toml` files or the wix version. Today nothing checks.
- [ ] **Task B.2: one fixed name per platform,** no version in the file name (`Terax-linux-x86_64.AppImage`, `Terax-macos-aarch64.dmg`, `Terax-macos-x86_64.dmg`, `Terax-windows-x86_64-setup.exe`), so a download link never changes.
- [ ] **Task B.3: `latest.json`** on the release: version, url and sha256 per asset. Install docs and a future updater read it.
- [ ] **Task B.4: fewer formats.** Proposed: AppImage + `.deb` on Linux (drop `.rpm`, which is already allowed to fail), `.dmg` on macOS, NSIS on Windows (drop `.msi`). The user decides.

## Later, each its own plan

- Send a prompt to another agent and wait until it is idle or blocked, in one control call that refuses when the agent sits at an approval dialog.
- Screen-rule status (working, blocked, idle) for agents without hooks.
- Several simultaneous viewers of one space (Phase 4 of `2026-12-03-independent-terminals`), which the host's attach makes cheap.

## Risks

- **Two copies of history.** The host and the app each hold up to 8 MiB per PTY. Accepted for now; the app-side copy can shrink to what its views need later.
- **A stale host.** A host that never restarts keeps old bugs. The capability check (7.2) and a visible host version in Settings are the answer; the protocol rule keeps old hosts usable.
- **Orphaned shells.** Shells no layout names must be listed, never hidden (5.2), or the machine fills with forgotten processes.
- **systemd and launchd lifetimes** (4.2) are the part most likely to fail in the field; it gets a scripted check per OS before Phase 5.
- **Endpoint protection** on Windows may block a binary copied into the data dir and started detached. The fallback (5.4) keeps the app usable; signing the Windows agent is the real fix and is outside this plan.
- **Windows** has no fd handoff. Shells survive app updates there, not host updates.
- **Security.** The host gives full shell access to anything that can reach its socket: mode 0600, peer uid check, no TCP. The web-remote grant checks stay in the app, in front of the host.
- **Upstream drift.** If upstream's 0.10 lands its own PTY service, Phases 3 to 5 follow its shape instead; Phases 1 and 2 hold either way.

## Order

1. Phase 0 (decisions), Phase 1 (resume) and Track B.1 can start at once; they do not touch each other.
2. Phase 2, then 3, 4, 5 in order. Phase 5 ships behind the flag and soaks before the flag's default flips.
3. Phase 6 only after 5 is the default. Phase 7 before the first release that changes the host. Phase 8 last.

Rough size: Phase 1 about a day; Phase 2 two to three days; Phases 3 to 5 two to three weeks together; Phases 6 to 8 about a week each.
