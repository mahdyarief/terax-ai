---
title: Touch on a terminal never selects on contact
author: Mahdy
date: 2026-11-30
branch: dydev
cost: { minutes: 38, tokens: 126284 }
id: l-6aa7e907
scope: repo
status: active
src: agent
touches:
  - src/modules/terminal/ghostty/selection/TerminalSelectionController.ts
---

On touch, TerminalSelectionController must not preventDefault and must not start a selection on pointerdown: a phone user's first gesture is a scroll. A vertical swipe dispatches a WheelEvent on the terminal root so the existing wheel path decides between scrollback, alternate-screen arrows and a mouse report for a TUI. A press that stays within 8px for 500ms selects the word under the finger and dragging then extends it; any tap outside a selection clears it. The terminal root also sets touch-action: none, so the browser does not pan or zoom instead.
