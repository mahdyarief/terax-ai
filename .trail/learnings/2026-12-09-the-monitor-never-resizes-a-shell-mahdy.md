---
title: "The monitor never resizes a shell on its own; a Fit button, off by default, does"
author: Mahdy
date: 2026-12-09
branch: dydev
cost: { minutes: 105, tokens: 1449945 }
id: l-5a7a6571
scope: repo
status: active
replaces: l-10e564d4
src: agent
touches:
  - src/web/RemoteApp.tsx
  - src/web/terminal/RemoteTerminal.tsx
  - src-tauri/crates/terax-agent/src/host/mod.rs
  - docs/superpowers/plans/2026-12-10-terminal-host/plan.md
  - docs/superpowers/plans/2026-12-10-terminal-host/round-2-report.md
  - src-tauri/src/lib.rs
  - src-tauri/src/modules/pty/mod.rs
  - src-tauri/src/modules/pty/remote.rs
  - CHANGELOG.md
  - src-tauri/crates/terax-agent/src/host/serve.rs
---

## Decided
- `/monitor` sends no resize by default, typing on or off, because a phone that showed or typed into a tab shrank the same terminal in `/app` on another device. It uses the scaled view (readable text, sideways scroll, pinch zoom).
- A Fit button (stored per browser, off by default) turns fitting on, because a phone used alone would otherwise be stuck with the desktop's wide grid.
- The owner of shells is a per-user host process that is a mode of `terax-agent` and reuses `terax-remote-protocol`, because the agent already speaks the PTY protocol and has no WebKit, so the install gains one small file.
- A size budget is a condition of the design, because the user approved the host only if Terax stays small and light: app binary near 20.6 MB, the agent at most 5 MB as host, no new dependency without asking, no async runtime in the host.
- "No daemon, no survival across restart" from the 2026-11-16 handoff plan no longer holds, because the user asked for shells to survive updates.
- The monitor takes a terminal's drawn size from its grid (columns and rows times the cell size), because the renderer keeps the canvas larger than the grid: it rounds the canvas up to 128 device pixels and keeps a bigger one when the grid shrinks by less than 256.
- Turning Fit off sends the shell back to the size it had before this page first fitted it, because on a headless host no other view ever takes the size back, so Fit off looked the same as Fit on.
- The host mints terminal ids from 1 for every host instance, and in-process terminals also start at 1. The app now keys a hosted terminal at `HOST_ID_BASE (1 << 31) + wire id`, so the two can never share a key. Seen live: turning the setting on while in-process terminals 1..3 were open, the host's ids 1..3 overwrote them and the new panes went blank (`pty_write: unknown id=1`).
- No registry insert overwrites: `PtyState::insert_new` refuses an occupied id and hands the session back so the caller ends it (in-process), closes the host pty (open) or detaches (attach).
- A reap removes only a session that has finished (`take_finished`). The overwrite was half the bug: the dropped session's reap named the id and took the newcomer that had replaced it.
- Saved leaves with a raw host id below the base are not carried over: round 2 was never released, and the frontend keeps the id it saved (it ignores `replay.ptyId`), so remapping an id in `view_ptys` cannot work.

## Tried and ruled out
- Fitting for any device with the input grant, and then fitting only while typing: both dropped because one shell has one size, so the user's other view still shrank whenever the phone typed.
- A third binary for the host: dropped because it ships a second engine for the same protocol.
- herdr's server-side cell rendering: dropped because Ghostty in the page wants raw bytes.
- Reading the canvas's CSS size as the terminal's size: with Fit on the terminal was drawn smaller than the screen with a blank band (a 42-row shell drawn as if it were 832 px tall), and with Fit off it scrolled past its last line.
- Closing a colliding host pty and opening another until the id is free: spawns and kills a bash per collision.
- A "first id" field in the protocol's `PtySpec`: a protocol and host change for what the app can fix alone.
- Restarting Terax after turning the setting on: hides it; every idle host exit (`--idle-exit 600`) starts the host's ids at 1 again.

## Watch out
- With Fit on, the old rule holds because one shell has one size: the view in use wins, and `/app` or a desktop pane takes the size back on focus.

In the code: `fit`, `readFit`, `saveFit` (`terax.monitor.fit`) and `canResize={fit && device.grant.input}` in `src/web/RemoteApp.tsx`; `fits` in `src/web/terminal/RemoteTerminal.tsx`.
- A host started by the `terax-remote` systemd unit dies with `systemctl restart`, because it sits in the unit's control group; it must start as its own unit.

In the code: `docs/superpowers/plans/2026-12-10-terminal-host/plan.md` (Size budget, Phase 4 Task 4.2).
- The page served by `--remote-serve` is the built `dist/`, also from a dev build: run `pnpm build` before checking a change to `/monitor` in a browser.
- The size to give back is kept in memory only, so a reload with Fit on forgets it.

In the code: `gridCssSize` in `src/web/terminal/view.ts`; `beforeFitRef` and the paint function in `src/web/terminal/RemoteTerminal.tsx`; `reusableDimension` in `src/modules/terminal/ghostty/gpu/CanvasBackingStore.ts`.
- `next_id.fetch_max(id + 1)` after a hosted insert is gone on purpose: with the base it would push in-process ids above 2^31.

In the code: `src-tauri/src/modules/pty/hosted.rs` (`HOST_ID_BASE`, `app_id`, `wire_id`, `attach`), `src-tauri/src/modules/pty/mod.rs` (`insert_new`, `take_finished`, `view_ptys`), tests in `pty/remote.rs` and `pty/mod.rs`.
- The PTY ack wire (`src-tauri/src/modules/pty/wire.rs`, `src/modules/terminal/lib/ptyWire.ts`) reserves bit 31 of every `pty_id` as `RESUME_FLAG`. The first cut keyed hosted terminals at `1 << 31`; in the live check every hosted pane failed with "pty output failed: pty id out of range" and showed nothing. `HOST_ID_BASE` is now `RESUME_FLAG >> 1`, and a test asserts the largest hosted id is below the flag.
- Unit tests passed with the 2^31 base because none of them sent an ack through the frontend encoder. Any new id range must be checked against both wire codecs, not only the Rust registry.
