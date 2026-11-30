---
title: "Under --remote-serve, show main: a hidden webview answers no rescue and no App to Monitor move"
author: Mahdy
date: 2026-11-30
branch: dydev
cost: { minutes: 105, tokens: 575481 }
id: l-6c097bf4
scope: repo
status: active
src: agent
touches:
  - src-tauri/src/lib.rs
  - src/main.tsx
  - src/app/App.tsx
  - src/modules/spaces/lib/spaceTransfers.ts
  - src-tauri/src/modules/web_remote/app/audit.rs
---

`--remote-serve` shows the main window on the Xvfb display instead of hiding it (`show()` in setup, `src-tauri/src/lib.rs`). `xwininfo` on aspirexc showed production's main window `IsUnMapped` while Terax Dev's was `IsViewable`; WebKit suspends a hidden webview's process, so every `emit_to("main", ...)` (a rescue, `SPACE_TABS_MOVED_EVENT`) went unanswered and App -> Monitor rolled back after its ack timeout. Setup's `show()` also removes the race with `main.tsx`'s own `show()` 50 ms after render: whichever ran second used to win, and setup ran later on a fast release load, leaving main hidden for the life of the process.

Do not hide main or move it off-screen: `tauri-plugin-window-state` saves its position, and a later desktop launch would restore the window out of sight. Showing it at its normal position is enough on an Xvfb host.

Proved on Terax Dev through the HTTP API: a probe device emitted `spaces:rescue` to main and got `rescue received` + `rescue adopted` in 3 ms, and a live relay PTY was rescued in 7 ms attach / 56 ms commit. `handoff timing` logs prepare/detach/moved/attach/ack/commit per live move, and handoff commands are exempt from the per-device invoke budget (a boot uses about 110 of 120), so a busy boot cannot starve the handoff it depends on.
