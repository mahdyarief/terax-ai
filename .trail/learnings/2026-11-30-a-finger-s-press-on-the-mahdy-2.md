---
title: "A finger's press on the terminal cancels its default, then focuses on lift and clicks a mouse-reading program"
author: Mahdy
date: 2026-11-30
branch: dydev
cost: { minutes: 18, tokens: 50410 }
id: l-694b1553
scope: repo
status: active
replaces: l-997643af
src: agent
touches:
  - src/modules/spaces/SpaceSwitcher.tsx
  - src/modules/spaces/lib/spaceHost.test.ts
  - src/modules/spaces/lib/spaceHost.ts
  - src/modules/terminal/ghostty/selection/TerminalSelectionController.ts
  - src/modules/terminal/ghostty/selection/TerminalSelectionController.test.ts
  - src/modules/terminal/ghostty/input/TerminalMouse.ts
---

## Decided
- A touch pointerdown on the terminal calls preventDefault, so the browser's emulated mousedown cannot blur the hidden input (the phone keyboard flashed open and shut). A still tap focuses the input on pointerup, inside the user gesture, so Android opens the keyboard.
- Because that also suppresses the emulated mousedown/mouseup, a still tap sends its own synthetic mousedown+mouseup at the finger when the program has mouse tracking on. TerminalMouse reads only mouse events, so without this a TUI's OK button or menu ignored taps.
- Canceling is safe for scrolling: the surface is `touch-action: none`; the controller scrolls through the wheel path.

## Tried and ruled out
- Never canceling a touch's default (the Phase B plan): the keyboard flickered.
- Canceling without the synthetic click: taps stopped reaching TUIs.

In the code: `handleTouchDown`, `handleTouchUp`, `sendTouchClick` and the `onTap` option in `src/modules/terminal/ghostty/selection/TerminalSelectionController.ts`; `TerminalMouse` in `src/modules/terminal/ghostty/input/TerminalMouse.ts`.
