---
title: "The monitor never resizes a shell on its own; a Fit button, off by default, does"
author: Mahdy
date: 2026-12-09
branch: dydev
cost: { minutes: 63, tokens: 1032095 }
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

## Tried and ruled out
- Fitting for any device with the input grant, and then fitting only while typing: both dropped because one shell has one size, so the user's other view still shrank whenever the phone typed.
- A third binary for the host: dropped because it ships a second engine for the same protocol.
- herdr's server-side cell rendering: dropped because Ghostty in the page wants raw bytes.
- Reading the canvas's CSS size as the terminal's size: with Fit on the terminal was drawn smaller than the screen with a blank band (a 42-row shell drawn as if it were 832 px tall), and with Fit off it scrolled past its last line.

## Watch out
- With Fit on, the old rule holds because one shell has one size: the view in use wins, and `/app` or a desktop pane takes the size back on focus.

In the code: `fit`, `readFit`, `saveFit` (`terax.monitor.fit`) and `canResize={fit && device.grant.input}` in `src/web/RemoteApp.tsx`; `fits` in `src/web/terminal/RemoteTerminal.tsx`.
- A host started by the `terax-remote` systemd unit dies with `systemctl restart`, because it sits in the unit's control group; it must start as its own unit.

In the code: `docs/superpowers/plans/2026-12-10-terminal-host/plan.md` (Size budget, Phase 4 Task 4.2).
- The page served by `--remote-serve` is the built `dist/`, also from a dev build: run `pnpm build` before checking a change to `/monitor` in a browser.
- The size to give back is kept in memory only, so a reload with Fit on forgets it.

In the code: `gridCssSize` in `src/web/terminal/view.ts`; `beforeFitRef` and the paint function in `src/web/terminal/RemoteTerminal.tsx`; `reusableDimension` in `src/modules/terminal/ghostty/gpu/CanvasBackingStore.ts`.
