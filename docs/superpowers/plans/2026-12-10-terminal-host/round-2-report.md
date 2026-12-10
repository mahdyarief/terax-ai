# Round 2 report: terminal host

Written 2026-12-10 by the round-2 agent, in a closing pass after R3 had been
committed but not closed. Follows "The round report" in `execution.md`. The
reviewer sees this repository, not the conversation.

## Summary

Phases 3, 4 and 5 are in on `dydev`, behind `terminal.host`, off by default.
`terax-agent host` is one process per user per machine: a peer-checked Unix
socket, a capability handshake (`host.v1`), PTYs, their replay logs and their
ids that outlive every client, started as its own transient unit so it outlives
the app that started it, copied out of the install and pruned, with a scrubbed
environment and the control endpoint moved to it. The app is a client: a hosted
shell runs through the same session pipeline as a server's, saved leaves view
their shells after a restart, quitting detaches, and a host that cannot start
says so once while terminals keep working in-process.

The closing pass fixed one real defect: quitting Terax would have **closed**
every hosted shell, because the session's killer always sent `PtyClose`. It also
finished the missing app-side tests, added the "Detached terminals" list and a
stop-on-quit action to the UI, and fixed a dependency guard that rejected the
agent's new engine dependency (see Deviations).

Nothing was run in the real app: the installed `terax --remote-serve` was
running, so no dev build was started. Task 3.6 stays open (no release with a
host exists yet), Task 5.5 (Windows) is written, not built, not run, and the
musl agents were not rebuilt (their Rust targets are not installed here).

## Commits

| Step | Commit | What |
|---|---|---|
| R0 | `58cffe21` | `refactor(pty)`: the engine is `terax-pty-core` (Tasks 2.2 to 2.4): sink trait for the hub, attachment/presentation types in the crate, `ShellControlEnv` moved with `shell_init`, the agent on the crate with its duplicate integration deleted |
| R1 | `c5cb7a1b` | `feat(protocol)`: v5 adds the host's vocabulary (`PtyList`, `PtyAttach`/`PtySnapshot`, `PtyDetach`, `PtyFacts`, `PtyClaimSize`; frozen fixtures) |
| R1 | `cb3176fc` | `feat(agent)`: sessions outlive a connection in host mode; replay and exit kept; ids minted by the host; one size controller per PTY |
| R2 | `c9cc9c67` | `feat(agent)`: `terax-agent host` on a peer-checked Unix socket, many clients, rotating log |
| R2 | `7284ff46` | `feat(host)`: the host outlives the app that started it (transient user unit, `setsid` fallback) |
| R2 | `71fd437b` | `feat(host)`: two clients racing start one host (lock file) |
| R2 | `937fdc28` | `feat(host)`: the control endpoint belongs to the host (per-pane tokens, hooks queue for the next attach) |
| R2 | `4dd46b16` | `feat(host)`: the app copies the host out of its install and prunes copies |
| R2 | `5c58ea46` | `feat(host)`: the host starts with an allow-listed environment |
| R2 | `f829e966` | `feat(host)`: a host nobody needs any more goes away (idle grace, uninstall hook) |
| R2 | `3013a448` | `feat(host)`: the local host is checked by capability, not version |
| R3 | `cb2dd424` | `feat(pty)`: run terminals on the host behind `terminal.host` (hosted session, boot attach, quit detach, fallback behind the flag) |
| R3 | `f0f694a8` | `feat(settings)`: `terminal.host` applies on boot and falls back out loud |
| R3 | `03e8e1a1` | `feat(settings)`: one row for background terminals |
| closing | `9ac886ed` | `test(deps)`: the agent may use the engine, whose tokio is channels only |
| closing | `733fcf1c` | `fix(pty)`: quitting lets a hosted shell run on |
| closing | `d7fd85a2` | `feat(settings)`: background terminals are visible, and quitting can stop them |
| closing | `4c6f37d8` | `chore(test)`: follow the bash integration to the engine crate |
| closing | `422b80b5` | `test(host)`: a busy machine gets a minute to answer, not twenty seconds |
| closing | (this commit) | `docs(plan)`: this report, the plan's boxes and Status line, the learning |

## Tasks

| Task | State | Where it stands |
|---|---|---|
| 2.2 move the engine | done | `58cffe21`; `cargo tree -p terax-pty-core` has no `tauri` |
| 2.3 control environment is an input | done | `ShellControlEnv` is a parameter of `shell_init`, lives in the crate |
| 2.4 the agent uses the engine | done | agent spawns through `terax-pty-core`; its integration copy is gone; `tests/contract.rs` passes |
| 3.1 sessions outlive a connection | done | `Ptys::host()` is process-wide; a dropped connection detaches |
| 3.2 replay and exit kept | done | `ReplayLog` per PTY, exit code kept for a detached end |
| 3.3 new messages and fixtures | done | `c5cb7a1b`; frozen fixtures; a v4 peer is refused, unknown optional fields accepted |
| 3.4 ids belong to the host | done | host mints ids and one `instance_id` |
| 3.5 one size controller | done | a resize from a non-controller is refused until it types or claims |
| 3.6 compatibility test | **open** | no previous release has a host; nothing to run against |
| 4.1 `terax-agent host` | done | socket, peer uid check, many clients, rotating log |
| 4.2 escape the client's lifetime | done, Linux | scripted check passes here; macOS launchd and Windows breakaway are written, not built, not run |
| 4.3 find or start | done | lock file; two clients start one host |
| 4.4 the control endpoint moves | done | per-pane token granted over the host's control socket; hooks queue while no app is attached |
| 4.5 ship inside the app, run outside | done on Linux | copy, hash, atomic replace, prune of unused versions; the AppImage scripted check was not run |
| 4.6 a clean environment | done | allow-listed environment; `APPDIR`/`LD_LIBRARY_PATH` dropped |
| 4.7 removal | done, partly unverified | idle exit and the `.deb`/NSIS hooks are in; the uninstallers were not run |
| 4.8 capability, not equality | done | the local host is checked by capability |
| 5.1 a hosted session backend | done | `pty/hosted.rs` + `remote::parts`; the app's replay starts from `PtySnapshot` (test `an_attached_hosted_shell_replays_through_the_apps_session`) |
| 5.2 boot attaches | done | the app adopts the host instance; `view_ptys` attaches a saved leaf instead of spawning; unnamed shells listed in Settings, never killed silently |
| 5.3 quit detaches | done | `detach_every_shell` for hosted sessions; "Stop background terminals too" in the quit prompt asks the host to stop (tests `quitting_lets_a_hosted_shell_run_on`, `closing_a_hosted_tab_ends_its_shell`) |
| 5.4 the switch and the fallback | done | off by default; a failed start says so once and leaves terminals in-process (test `a_host_that_cannot_start_keeps_terminals_in_process`); a fallback session is still ended on quit, not orphaned |
| 5.5 Windows | **written, not built, not run** | named pipe, ConPTY in the host; this machine cannot build or run it |
| 5.6 Settings shows it | done | on/off, running count, version, "Stop all"; plus the detached list |

Phase 5's "Done when" (a restart of the installed app keeps a running
command) was **not** verified: see "Checked in the real app".

## Checks

Every cargo command ran from `src-tauri/` as
`(umask 022; systemd-run --user --scope -q --working-directory=$PWD -p MemoryMax=7G cargo …)`.

| When | Command | Result |
|---|---|---|
| closing | `cargo test -j 2 --locked --no-fail-fast` (full), three runs | run 1: 1792 passed, **1 failed** (`host::serve::tests::a_shell_opened_by_one_connection_survives_and_is_attachable_over_the_socket`, a 20 s read deadline); run 2: **1792 passed, 0 failed**; run 3 (after the detach fix): 1791 passed, **1 failed** (`tests/host.rs::an_exited_shell_stays_listable_with_its_code`, 30 s with no output); run 4 (final): **1792 passed, 0 failed**. Both failures pass alone and per crate (`-p terax-agent`: 34 lib + 3 host tests, the host test binary in 0.3 s), are in Phase 4 code this round did not change, and are load timeouts — reported as a flake, not a pass |
| closing | `cargo test -p terax-workspace-core --test dependencies` | 4 passed (2 failed before the fix) |
| closing | `cargo clippy -j 2 --locked --workspace --lib --tests -- -D warnings` | clean |
| closing | `cargo test -p terax --lib -- modules::pty::` | 125 passed |
| closing | `cargo test -p terax-agent --lib -- host::serve::tests` | 6 passed, 30.6 s (the host's own idle grace) |
| closing | `sh scripts/host/survives-a-unit-stop.sh src-tauri/target/release/terax-agent` | PASS: the host outlived the app's unit; no unit or process left |
| closing | `pnpm test` | 412 files, 5328 passed, 52 skipped (before the bashrc path fix: 3 suites and 1 test failed with `ENOENT`) |
| closing | `pnpm lint` | exit 0; 147 warnings, 1 info (baseline), 0 errors |
| closing | `pnpm check-types`, `pnpm exec tsc --noEmit -p .` | exit 0 |
| closing | `pnpm exec biome check` on the touched frontend files | 1 pre-existing warning (`as any` in `useSpacesBoot.test.ts:11`), 0 errors |
| R2/R3 | the per-task runs of those steps | not in this transcript; every one of their tests is in the suites above |

Tests added in this closing pass:

- `crates/terax-workspace-core/tests/dependencies.rs`: `the_engine_names_tokio_only_for_channels` (manifest: `default-features = false, features = ["sync"]`; every source mention is `tokio::sync`; fails if there is nothing to check).
- `pty/remote.rs`: `an_attached_hosted_shell_replays_through_the_apps_session`, `quitting_lets_a_hosted_shell_run_on`, `closing_a_hosted_tab_ends_its_shell` — each serves the real agent in host mode over pipes.
- `pty/hosted.rs`: `a_host_that_cannot_start_keeps_terminals_in_process`.
- `pty/mod.rs`: `the_app_takes_the_hosts_instance_so_saved_leaves_match_it`.
- `spaces/lib/useSpacesBoot.test.ts`: `a_re_attached_leaf_resumes_nothing_because_its_shell_never_stopped`.

## Sizes

Measured 2026-12-10 after `pnpm tauri build --no-bundle`, `cargo build --release
-p terax-agent` and `cargo build --release -p terax-cli`, Linux x86_64.

| Binary | Bytes | Round 1 / baseline | Limit | Verdict |
|---|---|---|---|---|
| `target/release/terax` | 20,851,232 | 20,614,200 / 20,597,816 | 21,122,192 | holds; +237,032 over round 1 |
| `target/release/terax-agent` | 3,777,224 | 3,481,152 / 3,483,520 | 5,242,880 | holds; +296,072 |
| `target/release/terax-cli` | 514,704 | 514,704 | 514,704 ± 10 KB | holds; byte-identical |

The first `stat` of `terax-cli` read 525,784 bytes: that file was dated
2026-12-01 and had not been rebuilt since. A fresh `cargo build -p terax-cli`
produced 514,704, the baseline exactly. The three numbers above are from fresh
builds.

The two musl agents were **not rebuilt**: `rustup target list --installed` shows
only `x86_64-unknown-linux-gnu`, and the round's rules forbid installing a
toolchain here. Their sizes are unknown for this round; the next release build
must run `pnpm build:agent` on a machine that has the targets.

## Memory

Release `terax-agent host`, Linux x86_64, `VmRSS` from `/proc/<pid>/status`,
socket, lock and log inside a temp dir of my own:

| Host | RSS |
|---|---|
| idle, no clients, no shells | 3,708 KB (3.6 MiB) |
| ten shells open (`sleep 45` each), no client attached | 6,064 KB (5.9 MiB) |

The host stayed under the plan's 10 MB idle budget, and ten shells cost about
2.4 MB on top of idle (their replay logs grow only as they produce output).
Shells were `sleep 45`, so they ended on their own; the host then exited on its
60 s idle grace. No host process or temp dir was left.

## Checked in the real app

Nothing. The installed `terax --remote-serve` was running (PID 398171), which
the rules count as the installed app being open, so `pnpm dev:app` was not
started, no window was closed and `terminal.host` was not touched in the
installed app's settings.

## For the user to check

Close the installed Terax (and its `terax-remote`) first, then:

1. `pnpm dev:app` (Terax Dev, its own identifier, data dir and socket).
2. Settings → General → Terminal: turn **Background terminals** on.
   **Expected:** the row says running with a version, and "Stop all" appears.
3. Open three terminals, run a command in each (`sleep 600; echo done`, `top`,
   `tail -f` on a log). Quit Terax Dev and start it again.
   **Expected:** the same three shells come back with the output they already
   had, the commands still running; no new shell, no `claude --resume` line
   typed into any of them.
4. Repeat step 3 with **Background terminals** off.
   **Expected:** unchanged behaviour from before this plan: the layout is
   restored and each pane spawns a fresh shell in its saved folder.
5. With the setting on, type `exit` in one pane, then quit and restart.
   **Expected:** that pane opens a fresh shell; the others come back.
6. With the setting on, make the host unreachable (e.g. quit Terax Dev, delete
   `~/.local/share/<Terax Dev identifier>/host/`, or `chmod -x` its copy), then
   open a terminal.
   **Expected:** one message that terminals are running inside Terax, then a
   working terminal. Not a second message per pane.
7. With the setting on, open a terminal, quit Terax Dev without stopping it,
   then in a shell run `pgrep -af terax-agent` (expect the host copy alive), and
   start Terax Dev again. **Expected:** step 3's shells are viewable again and
   Settings lists any shell no tab names under "Detached terminals".
8. In the quit prompt with a running command, tick **Stop background
   terminals too** and quit. **Expected:** the host's shells end, and a restart
   shows plain shells.
9. Settings → the host row → "Stop all". **Expected:** the count goes to zero
   and the next terminal opens a new shell on the host.

## Leftovers

- `pgrep -af terax-agent` after the measurements and the scripted check: no
  process.
- `systemctl --user list-units --all 'terax-check-*' 'terax-host-*'`: no units.
- The measurement temp dirs (`/tmp/terax-host-measure.*`, `/tmp/terax-host-check.*`)
  are removed.
- The installed `terax-remote` was not touched.

## Parked questions

**1. Task 3.6 (compatibility against the previous release's host) stays open.**
No release has ever shipped a host, so there is nothing to run the current
client against. Options: (a) keep it open until the first release with a host,
then add the CI job — recommended; (b) add the job now behind a flag that skips
when no previous asset exists; (c) drop the task and rely on the capability
handshake. Recommendation: (a).

**2. The two musl agents are stale.** `x86_64-unknown-linux-musl` and
`aarch64-unknown-linux-musl` are not installed here, and so is `zig` if the
script needs it. Options: (a) install the targets on this machine and run
`pnpm build:agent` (needs network and a toolchain install, which the round
rules forbid without asking) — recommended only if you want the numbers in this
round; (b) rebuild them in the release workflow, where the toolchain already
exists — recommended; (c) leave them until the next release. Recommendation:
(b).

**3. A live host from this round may still be running from earlier passes.**
I checked and found none (`pgrep -af terax-agent`, no `terax-host-*` unit), but
the earlier passes started hosts in temp dirs too; if you see a
`terax-agent host --socket /tmp/terax-host-*`, it is from this work and can be
stopped by its PID.

## Deviations

**1. The engine keeps `tokio::sync`; the dependency guard was narrowed, not
widened.** `terax-agent` now depends on `terax-pty-core`, which uses tokio's
channels (a bounded writer queue with async backpressure, a oneshot per write,
a watch for the replay sequence). The guard in
`terax-workspace-core/tests/dependencies.rs` forbids tokio in the agent's tree,
so it rejected the new dependency. The two options were to replace those
channels with std or to accept tokio for channels only. I chose the second:
std has no multi-consumer watch or async bounded send, so replacing them means
hand-writing the same primitives and changing `Session::write`'s async contract
and the app's replay stream — a behaviour-risk change to the engine for a
translation-only step, with no size win. The guard is not just widened: a new
test reads the engine's manifest (tokio must be `default-features = false` with
exactly `features = ["sync"]`) and walks every `.rs` file under
`crates/terax-pty-core/src`, failing on any mention that is not `tokio::sync`,
and failing if there is nothing to check. No async runtime, reactor or I/O
thread is in either binary.

**2. "Quit and stop all terminals" is in the quit prompt, not a menu.** This
build has no application menu of its own (the only menu is macOS's default,
which `app_menu.rs` guards), so a separate menu item would be a new surface on
three platforms. The quit dialog that already asks about running processes now
offers **Stop background terminals too** when the host setting is on; it calls
`host_stop_all` before the window closes. Same intent as Decision 0.2, the
smallest surface that reaches every platform.

**3. The "Detached terminals" list is in Settings, read-only apart from "Stop
all".** Task 5.2 wanted host shells that no saved layout names to be offered,
never killed silently. Settings → Background terminals lists them (title, cwd,
agent). Opening one into a tab from there is **not** built: Settings is a
separate window (`SettingsApp`), so it would need cross-window tab creation.
They are visible and never ended without the user asking, but to use one the
user opens a terminal; that limitation is real and is why 5.2 is ticked with
this note.

**4. Detaching is a property of the session, set by the quit path.** The plan
said `close_every_shell` on `RunEvent::Exit` becomes a detach. Implemented as
`detach_every_shell`, which drains the sessions and marks only those whose
shell is the host's (`Parts::hosted`) as detached; `Session::end`/`Drop` then
send nothing for them. In-process sessions — including the fallback shells of a
host that failed to start — are still ended, so quitting cannot orphan them. A
close of the tab still calls `end`, which closes a hosted shell on purpose.

**5. Tests of the hosted path serve the real agent in-process over pipes.**
`pty/remote.rs`'s tests have no Tauri `AppHandle`, so `hosted::open` itself
(which needs one) is not under test. The tests start `terax_agent::serve` with
`host_mode: true` over `io::pipe` and drive it through the real
`RemoteWorkspace` client, which is the same code `terax-agent host` runs and
the same client the app uses; the socket, peer check and unit lifetime are
covered by the agent's own tests and by `scripts/host/survives-a-unit-stop.sh`.

**6. Three frontend tests pointed at the pre-Phase-2 path of `bashrc.bash`.**
The move to `terax-pty-core` took the script with it; `pnpm test` failed with
`ENOENT` on three suites. They now read
`src-tauri/crates/terax-pty-core/src/scripts/bashrc.bash`.

**7. Two full-suite runs were red on a timeout, not on a defect.** The host
attach test's 20 s read deadline elapsed once under a 1792-test run (its
deadline is now 60 s), and in another run `tests/host.rs`'s
`an_exited_shell_stays_listable_with_its_code` saw no output for 30 s. Each
passes alone, in its crate, and in the final full run; both are Phase 4 code
this pass did not change. They are recorded as load-sensitive, not as green
runs that did not happen.

## Not checked

- **Windows** (Task 5.5): named pipe, ConPTY in the host, the two extra agent
  targets, the NSIS uninstall hook — written behind `cfg`, not built, not run.
- **macOS**: launchd start, drag-to-trash removal, the native agent bundle —
  written, not built, not run.
- **The two musl agents**: not rebuilt; sizes unknown (see Parked questions).
- **An AppImage host**: the scripted check that a host started by an AppImage
  outlives its mount was not run (no AppImage built in this pass).
- **Uninstallers**: the `.deb`/NSIS hooks are in the tree but were not run.
- **A server's terminals over SSH**: no host configured; covered only by the
  in-process agent tests.
- **The real app**: no dev build, so every user-visible claim above (restart,
  fallback message, Settings row, Stop all) is unverified.
- **A host from the previous release**: none exists (Task 3.6).
