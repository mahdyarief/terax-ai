---
title: "A finger's press on the terminal must cancel its default, then focus on lift"
author: Mahdy
date: 2026-11-30
branch: dydev
cost: { minutes: 14, tokens: 228438 }
id: l-997643af
scope: repo
status: active
src: agent
touches:
  - docs/remote-serve.md
  - src-tauri/src/modules/web_remote/devices.rs
  - src-tauri/src/modules/web_remote/server.rs
  - src/modules/terminal/ghostty/selection/TerminalSelectionController.ts
  - src/modules/terminal/ghostty/gpu/WebGpuTerminalSurface.ts
  - src/modules/terminal/ghostty/webgl/WebGlTerminalSurface.ts
  - src/modules/terminal/ghostty/selection/TerminalSelectionController.test.ts
  - src/modules/terminal/lib/stickyCtrl.ts
  - src/modules/terminal/lib/stickyCtrl.test.ts
  - src/modules/terminal/ghostty/useGhosttyTerminalSession.ts
---

## Decided
- A touch pointerdown on the terminal calls preventDefault, and a still tap (no move, no long-press selection) focuses the hidden terminal input on pointerup. Without preventDefault the browser's emulated mousedown lands on the non-focusable surface div and blurs the input, so the phone keyboard opened and closed at once; a swipe worked only because a moved touch emits no emulated mouse events. Focusing on pointerup stays inside the user gesture, so Android opens the keyboard.
- Canceling is safe for scrolling: the surface is `touch-action: none`, so the browser never scrolled it; the controller scrolls through the wheel path.

## Tried and ruled out
- The Phase B plan said a touch must never have its default canceled. That is what caused the flicker.

## Watch out
- PaneTreeView's onMouseDownCapture no longer fires for a finger; the leaf still activates through its onFocus when the input is focused.
- The phone key row's Ctrl is sticky state applied in the session's onData, so it reaches every typed key, including the soft keyboard's beforeinput text.

In the code: `handleTouchDown`/`handleTouchUp` and the `onTap` option in `src/modules/terminal/ghostty/selection/TerminalSelectionController.ts`; `onTap: () => this.focus()` in both surfaces; `src/modules/terminal/lib/stickyCtrl.ts`; `src/modules/terminal/TerminalKeyBar.tsx`; `interactive-widget=resizes-content` in `index.html` and `web-index.html`.
