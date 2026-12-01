---
title: A browser allows six connections to a plain-HTTP Terax, and every open Terax tab keeps two of them
author: Mahdy
date: 2026-12-01
branch: dydev
cost: { minutes: 60, tokens: 0 }
id: l-c93f5e20
scope: repo
status: active
src: agent
touches:
  - src/modules/terminal/ghostty/useGhosttyTerminalSession.ts
  - src/web/tabs.ts
  - src/web/runtime/internals.ts
---

## Decided
- Over plain HTTP the browser uses HTTP/1.1 and opens at most six connections to one address, shared by every tab of that browser. An `/app` tab keeps two open for good (`/api/app/callbacks` and the held terminal output poll); a `/monitor` tab keeps two (`/api/tabs` and `/api/pty/<id>/stream`). Once the tabs together hold all six, each `pty_write` waits for a free connection that never comes.
- A hidden `/monitor` tab now closes its terminal stream and opens a new one when it is shown again, and a write that has not settled after 5 s shows "Typing is not reaching the terminal" (`INPUT_STALL_MS`).
- Over HTTPS (Settings → Remote, `tailscale serve`) the browser speaks HTTP/2 to the proxy and the limit should not apply; this was not measured.
- This was found while looking for the cause of "a terminal left open stops taking input" (2026-12-01), but it was not that cause: see the learning on parked terminals losing their output.

## Tried and ruled out
- A page cut off from the network for 30 s and for 100 s, and a page frozen for 90 s: the terminal took input again each time.
- The server: its log had no line at all during the three hours before the user's reload, so nothing was refused there.

## Watch out
- Measured on Terax Dev with Chromium: one `/app` tab and three `/monitor` tabs in one browser stop terminal input; a fourth `/monitor` tab does not even load. One `/app` and two `/monitor` tabs still worked.
- The stall is silent. `BoundedPtyWriter` sends one write at a time and waits for it with no time limit, so one write that never settles holds every later keystroke, and the invoke `fetch` has no timeout either. Nothing reaches the host log, because a log line is an invoke too.

In the code: `BoundedPtyWriter.flush` in `src/modules/terminal/ghostty/useGhosttyTerminalSession.ts`; `subscribeTabs` in `src/web/tabs.ts`; `invoke` in `src/web/runtime/internals.ts`.
