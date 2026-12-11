# Phase 4 design: the host process

Status: draft for review, 2026-12-10 (round 1). No code. Written after reading
`plan.md` Phase 4 and "One app, one install", `src-tauri/crates/terax-agent/src/{main,serve}.rs`,
`scripts/build-agent.mjs`, `src-tauri/tauri.nosign.conf.json`,
`src-tauri/src/modules/control.rs`, `.github/workflows/release-dy.yml`, and the
2026-12-09 learning about a host started by a systemd unit.

Phase 3 makes the PTY set survive a connection. Phase 4 gives that set a process
of its own: `terax-agent host`, started by the app when it needs it, never
installed, enabled or updated by hand, and able to outlive the app that started
it. The hard part is not the protocol; it is the three lifetimes (systemd
transient unit, launchd job, Windows process), the app-dir copy the host must
run from, and uninstalling without leaving a process behind.

## Types and commands

`terax-agent` grows a subcommand (its `main.rs` already parses `host`-less
arguments; this adds one mode):

```
terax-agent host [--socket <path>] [--log <path>] [--idle-exit <secs>]
terax-agent host --import <sock> <token>    # Phase 7 only; refused today
```

The app-side client is not a new dependency: `terax-remote-protocol` over a
`UnixStream` or a named pipe. Blocking threads, as `serve.rs` does today, so no
async runtime enters the host.

```rust
// terax-agent/src/host/mod.rs
pub struct Host {
    ptys: Mutex<BTreeMap<PtyId, Arc<HostPty>>>,   // Phase 3 types
    instance: String,                             // minted once
    clients: Mutex<BTreeMap<ClientId, ClientSink>>,
    control: ControlEndpoint,                     // Task 4.4
    started_ms: u64,
}
```

Socket (Linux/macOS):

| Item | Value |
|---|---|
| path | `$XDG_RUNTIME_DIR/terax/host.sock`; when unset, `$TMPDIR/terax-<uid>/host.sock` |
| directory | mode `0700`, created by the host, owner-checked before use |
| socket | mode `0600`, `SO_PEERCRED`/`LOCAL_PEERCRED` must say the same uid as `geteuid()` |
| stale file | a socket that refuses a connect is unlinked and replaced under a lock file (`host.lock`, same directory) |
| Windows | `\\.\pipe\terax-host-<sid>` with a security descriptor for the current user only; no TCP anywhere |

`peer uid changed` or `not your socket` is logged and the connection closed,
never answered.

## Process start per OS

The app must not be the host's parent in a way that ties lifetimes. Each OS gets
the mechanism that already exists there:

- **Linux, systemd present:** `systemd-run --user --unit=terax-host --collect
  --property=Type=exec -- <copy> host --socket …`. A transient unit of its own,
  so `systemctl --user restart terax-remote` and the app quitting do not touch
  it. This is the 2026-12-09 learning made code: a host inside the
  `terax-remote` unit's cgroup dies with that unit's restart.
- **Linux, no systemd (containers, musl distros):** `setsid` with stdio on
  `/dev/null` and the scrubbed environment, started from the copy.
- **macOS:** a one-shot launchd job (`launchctl submit`-style, as herdr does) that
  forks the host and exits; the host is not a child of the app's process group
  and survives the app quitting.
- **Windows:** `CreateProcess` with `CREATE_BREAKAWAY_FROM_JOB` when the app runs
  inside a Job object, and `DETACHED_PROCESS`; the host must not be in the app's
  job, or closing the app kills it.

`find or start` (Task 4.3): the client connects; on `ENOENT`/`ECONNREFUSED` it
takes `host.lock` (exclusive, `flock`/`LockFileEx`), starts the host, and waits
bounded (5 s) for the socket to accept. Two clients racing start exactly one
host because the loser finds the winner's socket after it takes the lock.

## Copy-out and prune

Nothing runs from the install location (an AppImage mount disappears; a Windows
`.exe` is locked while running, so an update could not replace it).

| Step | Rule |
|---|---|
| source (Linux) | the installer's own static `agents/terax-agent-<arch>-linux-musl` (`tauri.nosign.conf.json:5-7`); zero new bytes in the installer |
| source (macOS, Windows) | one native `terax-agent` in the bundle resources (`scripts/build-agent.mjs` grows those two targets) |
| destination | `<data dir>/host/<version>/terax-agent` (`$XDG_DATA_HOME/terax` or the platform data dir) |
| copy | temp file in the same directory, `write`+`fsync`, `chmod 0755`, `rename` over the destination; skipped when the file exists and its sha256 matches the source |
| corrupt copy | hash mismatch → replaced, never deleted first (so a failed rename leaves a working old copy) |
| prune | at app start, every `<version>` directory no running host was started from is removed; a directory whose host holds `host.lock` or whose `host.pid` is alive is never touched |
| size | one copy per version in use, at most 5 MB each (the agent's budget) |

The app records the copy it started in `<data dir>/host/<version>/started` (JSON:
pid, socket, started_ms, source hash) so prune and Settings can both answer
"which host is running, from which version".

## A scrubbed environment

A host started from an AppImage inherits `APPDIR`, `APPIMAGE`, `LD_LIBRARY_PATH`
and friends, and every shell it ever spawns would carry them after the AppImage
is gone. The host therefore starts with an allow-list:

- kept: `HOME`, `USER`, `LOGNAME`, `PATH` (with every bundle path removed),
  `LANG`, `LC_*`, `XDG_*`, `SHELL`, `TERM`, `TZ`.
- dropped: `APPDIR`, `APPIMAGE`, `ARGV0`, `OWD`, `LD_LIBRARY_PATH`,
  `LD_PRELOAD`, `GDK_*`, `GIO_*`, `GTK_*`, `QT_*`, `WEBKIT_*`, `PYTHON*`,
  `SNAP*`, and every `TERAX_*` the app sets for its own process.
- each `PtyOpen` carries the environment its client wants on top (`PtySpec.env`,
  already on the wire), so the app's own workspace variables still reach a shell.

Test (Rust): a host started with `APPDIR` and `LD_LIBRARY_PATH` set spawns a
shell whose `/proc/self/environ` has neither, and which still sees `HOME` and
the client's `PtySpec.env` entry.

## The control endpoint moves to the host

Today `ControlState` binds a loopback TCP port in the app and bakes the address
and a per-pane token into each shell's environment (`pty/shell_init.rs:220-234`,
`control.rs`). With the host owning the shells, the address must be the host's,
or a shell that outlives the app calls a port nobody is listening on.

- `TERAX_CONTROL_ADDR` becomes the host's socket path (a path, not a port), and
  `TERAX_CONTROL_TOKEN` stays a per-pane token the host mints; the same
  descriptor file (`control.json`) names the socket for `terax-cli`.
- A hook request carries the pane token; the host maps it to a PTY and forwards
  the event to every attached app client, in order.
- **While no app is attached**, events queue in a bounded ring (256 events,
  drop-oldest for the informational kinds, never for a decision request). The
  next attach receives the queue before any new event. A decision request with
  no UI attached is answered `ask` immediately, as it is today when no window is
  ready.
- `terax-cli` talks to the host for terminal actions and stays a thin client; its
  AI/fs commands keep their app path until Phase 8.

Test (Rust): a hook sent while no app is attached is delivered on the next
attach, in order, exactly once.

Task 4.4 is the one place where a security rule could drift: the socket is
`0600` and peer-checked, which is *at least* what the loopback port with a token
gives, but the web remote's own policy (pairing, grants, `/app`) stays entirely
in the app in front of the host and is not touched.

## Removal

| Installer | What it does |
|---|---|
| NSIS (Windows) | uninstall hook asks the host to stop (a `HostStop` request over the pipe), waits 5 s, then terminates the process it recorded in `started` |
| `.deb` | `prerm` sends the same request to the socket, then `rm -rf <data dir>/host` |
| `.dmg` (drag to trash) | no hook: the host exits once it has no shells and no client for 10 minutes **and** the app binary that started it is gone (checked by the path in `started`) |
| AppImage (delete the file) | same grace rule |

Test (Rust): a host that cannot find the app that started it, with no shells and
no clients, exits after the grace; with one shell it stays.

The 10-minute grace is the same constant as Phase 3's exited-PTY memory, so a
host with nothing to serve leaves the machine idle-free.

## Capability, not equality

Today the app refuses an agent whose version differs from its own. From Phase 4
the local host is checked by capability (`host.v1`, `host.replay`,
`host.exit-memory`) instead, which is what lets a host from the previous release
keep serving after an update. Servers over SSH keep the version equality check
until Phase 8.

Settings shows the host as part of Terax: "Background terminals: on, 3 running",
the host's version, and one switch (Phase 5, Task 5.6). No install, enable or
update action exists in the UI.

## Scripted checks per OS

Each check is a shell script under `scripts/host/` that runs in CI on its own
OS, exits non-zero on failure, and prints what it saw:

| OS | Script | Asserts |
|---|---|---|
| Linux (systemd) | `survives-a-unit-stop.sh` | start the host from a transient unit, open a shell, `systemctl --user stop terax-host`, the host and the shell are still alive; `HostList` still names it |
| Linux (AppImage) | `survives-the-appimage.sh` | a host started by a built AppImage keeps its shell after the AppImage process and mount are gone |
| macOS | `survives-the-app-quit.sh` | a host started through the launchd job keeps its shell after the app quits |
| Windows | `survives-the-app-quit.ps1` | a host started detached is not in the app's job: closing the app leaves the shell running (command-level; the PTY tests are Unix-only, so this is the Windows evidence) |

Every script also checks the scrubbed environment (no `APPDIR`, no
`LD_LIBRARY_PATH` in a shell's environment) and the socket's mode.

## Risks

- **systemd and launchd lifetimes are the field's weak point.** A transient unit
  that `--collect`s is gone once it exits, but a user session bus that is not
  running (ssh without lingering) makes `systemd-run --user` fail; the fallback
  is `setsid`, and the report must say which path a machine took.
- **Endpoint protection on Windows** may block a binary copied into the data
  directory and started detached. The permanent in-process fallback (Task 5.4)
  keeps the app usable; signing the Windows agent is the real fix and is outside
  this plan.
- **A stale host** never restarts and keeps old bugs; the capability check plus
  the version in Settings is the answer, and Phase 7's handoff is how it is
  replaced without losing shells.
- **The socket is full shell access.** `0600`, peer uid, no TCP, and the web
  remote's checks stay in the app.
- **Prune can race a starting host.** It takes `host.lock` too, and a directory
  with a live pid or a held lock is never removed.
