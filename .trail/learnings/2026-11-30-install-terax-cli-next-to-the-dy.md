---
title: "Install terax-cli next to the app binary; never cap the remote service's memory"
author: Dy
date: 2026-11-30
branch: dydev
cost: { minutes: 161, tokens: 1756675 }
id: l-c58e3c3f
scope: repo
status: active
src: agent
touches:
  - src-tauri/src/modules/control.rs
  - src-tauri/Cargo.toml
  - src-tauri/src/modules/pty/mod.rs
  - src-tauri/src/modules/pty/handoff.rs
  - src-tauri/src/modules/pty/attachment.rs
  - src-tauri/src/modules/web_remote/app/sessions.rs
  - src/modules/spaces/lib/useSpacesBoot.ts
  - src-tauri/src/lib.rs
  - src-tauri/src/modules/web_remote/app/audit.rs
  - src/app/App.tsx
---

`copyWithCommand` counted a `copy` event as fed even when `event.clipboardData` was null, so `execCommand("copy")` returning true looked like success while nothing was written; the old clipboard stayed and the next paste showed it. Claim success only after `setData`, then try the textarea fallback. The key path also swallowed the rejection; it now toasts "Copy failed", so a copy that wrote nothing can never look like one.

Unconfirmed on the device: Android Chrome + mouse drag + Ctrl+C. The unit test locks the silent case; the user's paste on production is the proof.

## Decided
- terax-cli stays a separate sidecar binary (Tauri externalBin), not merged into the app. Agent hooks, SSH askpass and the in-terminal `terax` command start it often and need ~1 ms startup without loading GTK/WebKit; on Windows the app is a GUI-subsystem binary with no console.
- The "terax-cli not found" warning on aspirexc came from the install step, not the build: tauri-build already puts terax-cli beside terax in target/release, but deploys copied only the app binary. Fix is to install both together.
- User approved: kill the orphan Xvfb displays, install the CLI, restart terax-remote.
A reload of `/app` parks the relay's PTYs for its own label instead of rescuing them to `main`. `create_or_reuse` calls `RelayHost::park_relay`, which freezes each live terminal with `prepare_park` (a handoff whose `to` is its own host), records the set in `PtyState.parked`, then rebuilds the relay window as before. The new page asks `remote_take_parked` at boot, attaches them in one `pty_attach`, stamps the saved leaves and commits. A set nobody takes goes back to the label after DISCONNECT_GRACE and is retired exactly as before.
Under `--remote-serve` the host's main window is shown natively in setup instead of hidden. `xwininfo` on aspirexc showed production's main window `IsUnMapped` while Terax Dev's was `IsViewable`; WebKit suspends a hidden webview's process, so every `emit_to("main", ...)` (rescue, `SPACE_TABS_MOVED_EVENT`) sat unanswered and App -> Monitor rolled back after its ack timeout.

`show()` in setup also removes the race with `main.tsx`'s own `show()` 50 ms after render: whichever runs second used to win, and setup always ran later on a fast release load, leaving main hidden for the life of the process.
A relay that goes away on a headless host parks its shells for the same device instead of rescuing them into a main window nobody can see. The set waits for the device's next `/app`, a revoke, or the 12 h session idle timeout; a revoke parks and then closes it, and the TTL closes it directly (`close_parked`). A desktop keeps the 60 s rescue to main.

`retire` now chooses park or rescue from `RelayHost::parks_on_close()` (true under `--remote-serve`). The reaper also sweeps parks whose session is already gone: desktop rolls a stale set back and rescues it to main, headless leaves it for the TTL.

## Tried and ruled out
- "Needs cargo-zigbuild/zig/musl to get the CLI": wrong, that is terax-agent (SSH remote agent), unrelated.
- MemoryHigh=1500M / MemoryMax on terax-remote.service: ruled out. The unit's cgroup holds every process started in Terax terminals (Claude, openclaude, MCP servers). Terax+WebKit is ~190 MB of ~1.6 GB; a cap would throttle or kill the user's agents.
- Lowering the "unauthorized resize" log to debug: hides a likely frontend bug (a view that lost its attachment keeps resizing). Token rounding via Number() was ruled out: attach tokens are counters from 1.
- `loginctl terminate-session` on closing SSH sessions had no effect; SIGTERM to the Xvfb PIDs worked.
Keeping the relay window alive across a reload: Tauri 2.12 removes a webview's JS listeners only on destroy, and the relay forwards unknown callback ids to the page, so every event duplicates. See 2026-11-28-a-browser-page-must-never-reuse.

Spare every `Detached` session on destroy: an ordinary handoff whose target vanished would leak a shell. `spares_destroyed_window` spares a self-targeted `Detached` only when its handoff id is the one in `parked` for that label.

## Watch out
- On aspirexc, Xvfb :99 belongs to orca.service and the terax-remote one is whichever xvfb-run -a picked. Never kill Xvfb by display range.
- Manual `xvfb-run` over SSH leaves Xvfb orphans when the session drops; test through the service or `systemd-run --user --scope`.
- Summed RSS overstates what killing processes frees (shared pages): 14 Xvfb "830 MB" freed ~70 MB.
- Restarting terax-remote ends every terminal, including an agent session running inside it.

In the code:
- Deploy: `install -m 755 src-tauri/target/release/terax src-tauri/target/release/terax-cli ~/.local/bin/`
- Lookup is only beside current_exe: src-tauri/src/modules/control.rs find_bundled_cli
- Verify in a Terax shell: `type terax` shows a function; shell integration defines terax() -> $TERAX_CLI
- CLI reports 0.9.3 because [workspace.package] version in src-tauri/Cargo.toml isn't bumped by release; compatibility is PROTOCOL_VERSION, so cosmetic.
`Attachment::prepare` refuses `to == host`, so parking has its own `park`/`prepare_or_park`. Keep the pre-detach insert into `parked`: the relay window is destroyed right after, and without it the destroy reaps the set. Only one handoff id may own a parked set, because the page attaches them all at once; a second park rolls the previous set back to the label first.
Do not hide main under `--remote-serve`, and do not move it off-screen either: `tauri-plugin-window-state` saves its position, and a later desktop launch would restore the window out of sight. Showing it at its normal position is enough on an Xvfb host.

Proved on Terax Dev with the HTTP API: a probe device emitted `spaces:rescue` to main and got `rescue received` + `rescue adopted` in 3 ms, and a live PTY in the relay was rescued in 7 ms attach / 56 ms commit. `handoff timing` now logs prepare/detach/moved/attach/ack/commit per live move, and handoff commands are exempt from the per-device invoke budget (a boot uses about 110 of 120).
The TTL uses `SESSION_IDLE_TIMEOUT` (12 h) from park time, not from the session's last activity: a park has no session to ask. `close_parked` kills the shells; rollback would return them to a relay window that no longer exists.

Proved on Terax Dev through the HTTP API: a session with no subscriber parked after its 60 s grace (`parked ... n=1`, no rescue), and the next session took the same PTY with its scrollback and committed.

## Why
The relay label is stable per device, so the reloaded page is the same owner. Rescue made the hidden main window's JavaScript the single point of failure for a reload, and on a headless host it never answered: 15 s timeout, then `pty session dropped`, then fresh shells.
The rescue handoff and App -> Monitor both depend on main's JavaScript. A hidden window is not merely invisible; WebKit stops delivering to it.
On a headless host main is mapped but invisible, so rescuing there keeps a shell alive for a window no one can reach. Parking is the only disposition the device can actually come back to.

## Also
`adoptFrozenTerminals` now carries the attach, replay queue, commit and rollback for both a rescue and a reloaded page's parked set, so the two paths cannot drift. C1: a flood with no page attached stays bounded by `MAX_BUFFERED_BYTES` and arrives complete (8 MiB test).
