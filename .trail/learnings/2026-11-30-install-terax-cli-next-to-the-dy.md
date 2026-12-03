---
title: "Install terax-cli next to the app binary; never cap the remote service's memory"
author: Dy
date: 2026-11-30
branch: dydev
cost: { minutes: 321, tokens: 2234366 }
id: l-c58e3c3f
scope: repo
status: active
src: agent
touches:
  - src-tauri/src/modules/control.rs
  - src-tauri/Cargo.toml
  - src/modules/terminal/ghostty/BoundedPtyWriter.test.ts
  - src/modules/terminal/ghostty/useGhosttyTerminalSession.ts
  - src/web/terminal/RemoteTerminal.tsx
  - src-tauri/src/lib.rs
  - src-tauri/src/modules/pty/hub.rs
  - src-tauri/src/modules/pty/mod.rs
  - src/modules/settings/store.ts
  - ".github/workflows/release-dy.yml"
---

## Decided
- terax-cli stays a separate sidecar binary (Tauri externalBin), not merged into the app. Agent hooks, SSH askpass and the in-terminal `terax` command start it often and need ~1 ms startup without loading GTK/WebKit; on Windows the app is a GUI-subsystem binary with no console.
- The "terax-cli not found" warning on aspirexc came from the install step, not the build: tauri-build already puts terax-cli beside terax in target/release, but deploys copied only the app binary. Fix is to install both together.
- User approved: kill the orphan Xvfb displays, install the CLI, restart terax-remote.
- `tauri.conf.json` sets `dangerousDisableAssetCspModification: ["style-src"]`, so the style policy the desktop app gets is the one written in `csp` (`'self' 'unsafe-inline'`).
- Why: when `index.html` has an inline `<style>` (the boot screen, added 2026-11-30), Tauri adds a nonce and hashes to `style-src`. A browser ignores `'unsafe-inline'` once a nonce or hash is present, so every style injected at run time and every `style="…"` attribute in injected HTML is refused.
- What the user saw on Windows (0.9.8-dy and 0.9.9-dy): in Raw and Split the editor text touched both edges and could not be scrolled, and Mermaid diagrams were very large with unclear arrows.
- The PTY hub answers a held poll with a keepalive every 5 s (was 30 s), the source of a handoff waits 20 s for the target's ack (was 10 s), and a hidden /monitor tab closes its /api/tabs stream as well as its terminal stream.
- Why: the production log of a "move here" to a phone (2026-12-02 01:09) showed the target's attach finishing at 30213 ms while the source rolled back at about 11 s. Over plain HTTP a browser has six connections per host across all tabs; /monitor tabs hold theirs for good (SSE), /app holds its callbacks SSE plus the output poll, so the page's invokes waited for the poll's 30 s keepalive.
Every /app and /monitor page opens one WebSocket at /api/ws. Its fetches and EventSources to /api/* and /scheme/* travel as numbered requests on that socket. The server answers each one with the same `respond()` as a normal HTTP request, so the handlers and their checks did not change. Over plain HTTP a browser allows 6 connections per host for all its tabs together. Each Terax page held two or more of them open (event streams, the terminal's long poll), so a "move here" waited 15–30 s and could roll back. On the socket the same move finishes within 3 s, even with 4 extra monitor tabs open.
When a /app page goes away (closed tab, sleep past the 60 s grace), the server rescues the relay's live terminals into main on a headless `--remote-serve` host exactly as on a desktop. The owner's next /app reclaims its spaces through `returnTo`; any other device can bring one of them to itself meanwhile. The user chose this on 2026-12-03: terminals must be independent of any view, and every page (monitor, /app on any device) is only a view that must never end or strand a shell.

## Tried and ruled out
- "Needs cargo-zigbuild/zig/musl to get the CLI": wrong, that is terax-agent (SSH remote agent), unrelated.
- MemoryHigh=1500M / MemoryMax on terax-remote.service: ruled out. The unit's cgroup holds every process started in Terax terminals (Claude, openclaude, MCP servers). Terax+WebKit is ~190 MB of ~1.6 GB; a cap would throttle or kill the user's agents.
- Lowering the "unauthorized resize" log to debug: hides a likely frontend bug (a view that lost its attachment keeps resizing). Token rounding via Number() was ruled out: attach tokens are counters from 1.
- `loginctl terminate-session` on closing SSH sessions had no effect; SIGTERM to the Xvfb PIDs worked.
- Looking for the cause in word wrap, the opaque gutter, touch handlers and flex heights. The web remote (`/app`) has its own policy and never showed the fault, so every probe in a browser passed.
- Blaming the build move from the local machine to GitHub: both use the same config and lockfile.
- A shorter keepalive alone: on Terax Dev with two visible extra /monitor tabs the target still needed about 10-15 s (several invokes, each waiting up to one keepalive), past the old 10 s ack.
- A protocol with its own channels per feature (invoke, callbacks, PTY, tabs). It meant rewriting every handler and both clients. Carrying generic HTTP requests reuses everything, and the transport layer (src/web/transport) stays framework-free for the Solid port.
- Keeping remote-runtime.js a classic script. Once it shares the transport chunk with the monitor page it must be `type="module"`. Module scripts run in document order, so it still runs before the app.
Parking a closed page's shells under the device's relay label on a headless host (commit 3111da6c, Mahdy's Nov 30 learning "A headless host parks a closed relay's shells for its device"). Parked shells have no window publishing them, so the monitor did not list them, and another device's "bring back" asked a relay window that no longer existed: the toast said "Its host window refused the move" (seen live: space "research" parked for one laptop, requested from a phone). The 12 h TTL that closed parked sets went with it.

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
- A fault only in the desktop app, with CSS that "disappears", points at the Tauri policy first. `/app` on Terax Dev cannot reproduce it.
- Moving the boot style to a file would also work, but any later inline `<style>` would bring the fault back; `src/app/tauriCsp.test.ts` fails if the two files disagree.
- Not checked on a real Windows install when this was written.

In the code: `src-tauri/tauri.conf.json` (`app.security`), `index.html` (boot `<style>`), `src/app/tauriCsp.test.ts`; Tauri's `replace_csp_nonce` in `tauri/src/manager/mod.rs`.
- Measured on Terax Dev: one desktop page moving a space to a second browser with two extra /monitor tabs. Visible tabs: before, the request never arrived in 30 s; after, attached at 15 s with no rollback. Hidden tabs (a phone shows one at a time): attached at 26 ms and the running loop kept printing.
- Orca avoids this class entirely: one daemon owns the shells, every client only subscribes over one multiplexed WebSocket, and there is no exclusive handoff to roll back. One connection per page is the real fix if this keeps biting.

In the code: `src-tauri/src/modules/pty/hub.rs` (`KEEPALIVE`), `src/modules/spaces/lib/attachWaiter.ts` (`timeoutMs`), `src/web/tabs.ts`.
- The upgrade is the only Origin/cookie check. The upgrade's cookie, host and origin are copied onto every carried request, after the page's own headers, so a page cannot replace them.
- Not carried, because they set cookies or are large or opened by the browser itself: /api/pair, uploads, downloads, /proxy. Keep `carries()` in ws.rs and `carriedPath()` in socketFetch.ts in sync.
- When the socket cannot open (an unpaired device gets 401, or an older server), requests fall back to plain fetch for 5 s. The 401 on the pairing screen is expected.
- In this dev box, Terax Dev and Playwright share a 768-task cgroup with Orca and MCP servers. Run them under `systemd-run --user --scope`, or pty_open fails with os error 11 and pages hang on "Loading".

In the code: src-tauri/src/modules/web_remote/ws.rs, src/web/transport/{socketFetch,fetchEventSource,install}.ts, app/serve.rs RUNTIME_SCRIPT_TAG.
Parking still exists for two cases: a reload (same device takes its set back at boot), and a revoke on a headless host (park, close the relay, then discard, so a revoked device's shells end). A reload's park nobody takes is rescued into main after the grace. The bring-back toast's "refused" reason was removed: the only path that used it was a failed `waitForWindowReady`/`emitTo`, which means the host did not answer.

In the code: `retire_label` and `retire_labels` in src-tauri/src/modules/web_remote/app/sessions.rs (`closes_revoked_shells` replaced `parks_on_close`), the reaper's parked-label loop, `expire_parked_after` removed from src-tauri/src/modules/pty/mod.rs, `bringBackFailureToast` in src/modules/spaces/lib/spaceTransfers.ts.
