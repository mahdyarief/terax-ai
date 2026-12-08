---
title: A closing space window only drops its views in the Destroyed hook; its spaces go back to main
author: Mahdy
date: 2026-12-04
branch: dydev
cost: { minutes: 394, tokens: 2941495 }
id: l-10e564d4
scope: repo
status: active
replaces: l-cf9788
src: agent
touches:
  - src-tauri/src/lib.rs
  - CHANGELOG.md
  - src/web/terminal/RemoteTerminal.tsx
  - src/web/terminal/view.test.ts
  - src/web/terminal/view.ts
  - docs/remote-serve.md
  - src/web/RemoteApp.tsx
  - src/modules/terminal/ghostty/webgl/WebGlCellRenderer.test.ts
  - src/modules/terminal/ghostty/webgl/WebGlCellRenderer.ts
  - src-tauri/src/modules/web_remote/ws.rs
---

## Decided
- The Destroyed hook in `lib.rs` runs `destroy_webview` (views dropped, PTYs kept) and `reset_views_of(label)`, so the window's spaces show in main again and main views their running shells. When main closes or the session ends it runs `cleanup_webview(AppShutdown)` instead, which closes every shell. A relay's label is left to its session, since a reload rebuilds the relay under the same label.
A 429 from the transfer limiter carries `Retry-After` (whole seconds until the oldest call leaves the 10 s window), and the browser upload waits that long without spending one of its six retries. Up to 60 back-to-back 429s per request, then it fails with "The host stayed busy".

## Tried and ruled out
- Rescuing the closing window's shells into main: deleted, see the learning "A window only views shells: closing or reloading it drops the view, the shells run on, and the store says where each space shows".

In the code: the `WindowEvent::Destroyed` hook and `is_remote_relay_label` in `src-tauri/src/lib.rs`.
Treating 429 like a network error: the six backoff waits add up to about 5 s, shorter than the 10 s window, so a folder of a few hundred small files (one PUT each, 64 transfer requests per 10 s) failed with "The host is busy (429)". Raising the budget was not done: it is a security limit and pacing is enough.

## Watch out
Nothing was logged on the host for these refusals; the only trace is the browser's message. Uploads go over plain fetch, not the page WebSocket (`socketFetch.ts` skips `/api/app/upload`).

In the code: `RateLimiter::admit_at` in `src-tauri/src/modules/web_remote/app/audit.rs`, `Transfers::admit` and `too_busy` in `app/transfers.rs`, `withRetry`/`retryAfterMs` in `src/modules/web-remote/transfers/upload.ts`.
