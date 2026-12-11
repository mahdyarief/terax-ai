# Background terminals in the web remote show what is true

**Status (2026-12-10):** planned, not started. The user approved opening the
four host commands to a browser with the app grant.

## Problem

On `/app` (a browser through `terax --remote-serve`), Settings → General →
"Background terminals" says **"not available in this build"** while the host
is running, and turning the switch on shows "Command is not allowed.
Terminals keep running inside Terax."

Cause, checked on 2026-12-10:

- `src-tauri/src/modules/web_remote/app/policy.rs:68-72` classifies
  `host_status`, `host_detached`, `host_set_enabled` and `host_stop_all` as
  `CommandClass::Native`, and `allowed_class` never allows `Native` to a
  browser. `handle_invoke` (`web_remote/app/invoke.rs:239-262`) answers 403
  "Command is not allowed."
- `src/settings/sections/GeneralSection.tsx:148-157` (`refreshHost`) turns any
  failure of `hostStatus()` into `host = null`, which line 397 renders as
  "not available in this build". A refused command looks like a missing
  feature.
- `src/modules/terminal/lib/HostBridge.tsx` is mounted in `App.tsx:2397` for
  every runtime, so a browser page also calls `host_set_enabled` on boot and
  gets the same 403 (toast "Background terminals are off").
- The setting itself is saved (`terminalHost: true` in
  `terax-settings.json`), and the desktop window, which runs headless under
  Xvfb for `terax-remote.service`, applied it: the host unit was running with
  the setting on. Only the browser's view of it is wrong.

On this setup there is no desktop window anyone can click, so a browser that
can only look would leave "Stop all" unreachable. That is why control is
opened too, not only status.

## Why opening them is safe

- The four commands (`src-tauri/src/modules/pty/hosted.rs:446-474`) do not
  depend on the calling window: `host_status` and `host_stop_all` take no
  window, `host_detached` reads the process-wide `PtyState.sessions`. A relay
  webview gets the same answer the desktop gets.
- No Tauri ACL blocks app commands per window (`src-tauri/build.rs` has no
  `AppManifest`); the relay already runs `pty_*` commands this way.
- A browser with the app grant may already call `pty_close_all` (class
  `Control`). `host_stop_all` closes the host's shells the same way; it adds
  no new power.
- Calling `host_set_enabled` twice with the same value (browser and desktop
  both applying the setting) ends in the same state.

## Decisions

| Command | New class | Why |
|---|---|---|
| `host_status` | `Read` | status for the Settings row |
| `host_detached` | `Read` | the "Detached terminals" list |
| `host_set_enabled` | `Control` | the switch; same class as `pty_open` |
| `host_stop_all` | `Control` | same class as `pty_close_all` |

- Still requires the app grant (`allowed_class` returns false without it);
  nothing changes for a device without it, nor for the monitor-only grant.
- `HostBridge` (apply-on-boot) runs **only in the desktop runtime**. The
  desktop process owns applying the setting at start; a browser page that
  loads must not start or stop the host as a side effect of booting. The
  switch in Settings still calls `host_set_enabled` from the browser, because
  the user asked for that.
- Settings tells a refused or failed status apart from "this build has no
  host": the row shows the error text instead of "not available in this
  build". "not available in this build" stays only for a status that really
  says so (`HostStatus.reason`, or the agent not found).

## Tasks

### 1. Policy (Rust)

- `policy.rs:68-72`: split the arm. `host_status | host_detached` →
  `Read`; `host_set_enabled | host_stop_all` → `Control`. Replace the comment
  with one line on why (the desktop window may be headless, so the browser is
  the only place a user can see and stop the host).
- Tests in the `tests` module of `policy.rs`, beside
  `a_browser_on_app_reads_the_hosts_resource_usage` (line 481):
  - `a_browser_with_app_access_sees_and_controls_the_terminal_host`: the four
    classes above, and `allowed(cmd, true, Transport::PlainRemote)` is true
    for each.
  - `a_browser_without_app_access_never_reaches_the_terminal_host`:
    `allowed(cmd, false, …)` is false for each, on every `Transport`.
- `every_command_in_generate_handler_is_classified` must still pass.

### 2. Boot apply only on the desktop

- `src/modules/terminal/lib/HostBridge.tsx`: return early (no invoke, no
  listener) when `isRemoteRuntime()` (`src/lib/remoteRuntime.ts`) is true.
  Keep the `terax://host-fallback` listener for the desktop only as well.
- Add a test if the file has a test neighbour; otherwise one small test that
  a remote runtime never calls `invoke("host_set_enabled")`.

### 3. Settings row tells the truth

- `GeneralSection.tsx` `refreshHost`: keep the error. State becomes one of
  `{ kind: "loading" } | { kind: "ok", status } | { kind: "error", message }`
  (or the smallest equivalent that fits the file's style).
- Row text:
  - error → `couldn't read status: <message>` (muted text), switch still
    usable;
  - ok + not running + `status.reason` → the reason;
  - ok + not running → `not running`;
  - ok + running → `N running · vX` (unchanged).
- `toggleHost` already refreshes after a failure; keep it.
- A test in a new `GeneralSection.test.tsx` only if mocking the section is
  cheap (look at `RemoteSection.test.tsx` for the pattern); otherwise extract
  the status → text mapping into a pure function next to `host.ts` and test
  that.

### 4. Checks

Run in this order, with the limits in the handover prompt:

1. `cargo test -j 2 --locked -p terax --lib -- web_remote::app::policy`
2. `cargo test -j 2 --locked -p terax --lib -- modules::pty::hosted`
3. `cargo clippy -j 2 --locked -p terax --lib --tests -- -D warnings`
4. `pnpm exec vitest run src/modules/terminal src/settings`
5. `npx tsc --noEmit`
6. `pnpm lint` (no new errors on changed lines)
7. `pnpm build` then `pnpm tauri build --no-bundle`; size of
   `src-tauri/target/release/terax` ≤ 21,122,192 bytes.

### 5. Live check (the user does it)

After the user installs the build and restarts `terax-remote`:

- `/app` → Settings → General: row shows `N running · v0.9.9-dy`, no toast
  on page load.
- Open a terminal on `/app`; the count goes up by one.
- "Stop all" on the phone: count goes to 0, the pane gets a fresh shell.
- Turn the switch off then on from the phone: no "Command is not allowed".

## Not in scope

- Any other `Native` command.
- A confirm dialog for "Stop all".
- Windows/macOS host work (plan `2026-12-10-terminal-host`, Task 5.5).
