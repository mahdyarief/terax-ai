---
title: "Install terax-cli next to the app binary; never cap the remote service's memory"
author: Dy
date: 2026-11-30
branch: dydev
cost: { minutes: 6, tokens: 61357 }
id: l-c58e3c3f
scope: repo
status: active
src: agent
touches:
  - src-tauri/src/modules/control.rs
  - src-tauri/Cargo.toml
---

## Decided
- terax-cli stays a separate sidecar binary (Tauri externalBin), not merged into the app. Agent hooks, SSH askpass and the in-terminal `terax` command start it often and need ~1 ms startup without loading GTK/WebKit; on Windows the app is a GUI-subsystem binary with no console.
- The "terax-cli not found" warning on aspirexc came from the install step, not the build: tauri-build already puts terax-cli beside terax in target/release, but deploys copied only the app binary. Fix is to install both together.
- User approved: kill the orphan Xvfb displays, install the CLI, restart terax-remote.

## Tried and ruled out
- "Needs cargo-zigbuild/zig/musl to get the CLI": wrong, that is terax-agent (SSH remote agent), unrelated.
- MemoryHigh=1500M / MemoryMax on terax-remote.service: ruled out. The unit's cgroup holds every process started in Terax terminals (Claude, openclaude, MCP servers). Terax+WebKit is ~190 MB of ~1.6 GB; a cap would throttle or kill the user's agents.
- Lowering the "unauthorized resize" log to debug: hides a likely frontend bug (a view that lost its attachment keeps resizing). Token rounding via Number() was ruled out: attach tokens are counters from 1.
- `loginctl terminate-session` on closing SSH sessions had no effect; SIGTERM to the Xvfb PIDs worked.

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
