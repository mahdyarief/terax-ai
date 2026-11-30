---
title: "A browser on /app pastes with its own paste event, never by reading the clipboard"
author: Mahdy
date: 2026-11-29
branch: dydev
cost: { minutes: 14, tokens: 67383 }
id: l-0767dd19
scope: repo
status: active
src: agent
touches:
  - src-tauri/Cargo.lock
  - src-tauri/Cargo.toml
  - src-tauri/src/lib.rs
  - src-tauri/src/modules/mod.rs
  - src-tauri/src/modules/sysmon.rs
  - src-tauri/src/modules/web_remote/app/policy.rs
  - src/modules/settings/store.ts
  - src/modules/statusbar/ResourceUsagePill.test.tsx
  - src/modules/statusbar/ResourceUsagePill.tsx
  - src/modules/statusbar/StatusBar.tsx
---

## Decided
- In the browser runtime, Ctrl+V / Cmd+V / Ctrl+Shift+V are not consumed on keydown. The browser then fires a native `paste` event on the terminal's input, and the existing paste handler sends `clipboardData` text on. A page gets that event's data without any permission prompt, even over plain HTTP.
- On by default, behind the preference "Paste into the terminal without a prompt" (`terminalPasteWithoutPrompt`), as the user asked for a setting.

## Tried and ruled out
- The old path, `readTerminalClipboard()`: `/app` is served over plain HTTP on the LAN (not a secure context), so `navigator.clipboard` is undefined and it fell back to `window.prompt("Paste text into terminal:")`, the modal users saw on every paste. Over HTTPS it would show the browser's clipboard permission prompt instead.

## Watch out
- With native paste on, Ctrl+V with an empty clipboard no longer reaches the program as a key in the browser, so an agent's own image paste through Ctrl+V does not trigger there.

In the code: `nativePaste` option in `src/modules/terminal/ghostty/input/GhosttyInputController.ts`, wired in `src/modules/terminal/ghostty/useGhosttyTerminalSession.ts` with `isRemoteRuntime()`; preference in `src/modules/settings/store.ts`; switch in `src/settings/sections/GeneralSection.tsx`.
