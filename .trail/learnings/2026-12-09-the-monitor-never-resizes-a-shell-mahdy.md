---
title: "The monitor never resizes a shell on its own; a Fit button, off by default, does"
author: Mahdy
date: 2026-12-09
branch: dydev
cost: { minutes: 1, tokens: 7465 }
id: l-5a7a6571
scope: repo
status: active
replaces: l-10e564d4
src: agent
touches:
  - src/web/RemoteApp.tsx
  - src/web/terminal/RemoteTerminal.tsx
---

## Decided
- `/monitor` sends no resize by default, typing on or off, because a phone that showed or typed into a tab shrank the same terminal in `/app` on another device. It uses the scaled view (readable text, sideways scroll, pinch zoom).
- A Fit button (stored per browser, off by default) turns fitting on, because a phone used alone would otherwise be stuck with the desktop's wide grid.

## Tried and ruled out
- Fitting for any device with the input grant, and then fitting only while typing: both dropped because one shell has one size, so the user's other view still shrank whenever the phone typed.

## Watch out
- With Fit on, the old rule holds because one shell has one size: the view in use wins, and `/app` or a desktop pane takes the size back on focus.

In the code: `fit`, `readFit`, `saveFit` (`terax.monitor.fit`) and `canResize={fit && device.grant.input}` in `src/web/RemoteApp.tsx`; `fits` in `src/web/terminal/RemoteTerminal.tsx`.
