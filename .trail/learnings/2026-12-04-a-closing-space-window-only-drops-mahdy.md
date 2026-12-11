---
title: A closing space window only drops its views in the Destroyed hook; its spaces go back to main
author: Mahdy
date: 2026-12-04
branch: dydev
cost: { minutes: 458, tokens: 3310695 }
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
- The host keeps sent output in the queue until the page acknowledges it (`front..head` in `QueueState`). The memory bound is unchanged: pending plus in-flight bytes were already capped at 2 MiB.
- The page asks for a resend with a "resume" entry in a poll or ack request: the pty id with bit 31 set (`RESUME_FLAG`) and the offset it has. It sends one after a poll that failed on the network (its answer may be lost), and when a data frame skips ahead of what it has.
- Native accepts a resume only at the acknowledged offset or at a sent chunk's end, and then sends the chunks after it again.
- Rebuilding from the replay log (`pty_resync`) is now only the fallback, for when native refused the resume. The page decides that a resume was refused only from a poll issued after native confirmed it (`resumedFrom` poll sequence), because an older response may still carry frames past the gap.
- The `/app` invoke path read `webview.url()` of the relay on every command, keystrokes included. In tauri-runtime-wry 2.12 `url()` is a `webview_getter!` round trip through the event loop, so every browser command waited for the host's GTK main thread. On the headless host that thread also runs the main window under Xvfb with software rendering. The relay always loads `remote-relay.html`, so its URL is now read once when the first relay loads and reused.
- Found while chasing "Typing is not reaching the terminal" with HTTPS through `tailscale serve`, where the six-connection limit does not apply and the host log was clean. Not proven to be the cause at the time of the fix: a main-thread sampler was idle while it ran.
- `/monitor` fits the shell to its screen only when typing is on and the device has the input grant, because a page that only watches took the shell's size just by showing the tab: with `/app` open on one device and `/monitor` on a phone, the `/app` terminal shrank to the phone grid.
- With typing off it uses the watch-only view (scaled text, sideways scroll) and sends no resize.

## Tried and ruled out
- Rescuing the closing window's shells into main: deleted, see the learning "A window only views shells: closing or reloading it drops the view, the shells run on, and the store says where each space shows".

In the code: the `WindowEvent::Destroyed` hook and `is_remote_relay_label` in `src-tauri/src/lib.rs`.
Treating 429 like a network error: the six backoff waits add up to about 5 s, shorter than the 10 s window, so a folder of a few hundred small files (one PUT each, 64 transfer requests per 10 s) failed with "The host is busy (429)". Raising the budget was not done: it is a security limit and pacing is enough.
- Blaming another view of the same terminal for the "lost bytes" error was wrong. `pty_resync` is authorized for the active attachment only. The log order (resync before lost bytes) is not evidence either, because page logs reach the host late.
- Resending from the acknowledged offset on every poll was rejected: acknowledgements trail delivery by design (the in-flight window), so it would duplicate every in-flight byte.
- Fitting for any device with the input grant, typing on or off (the earlier rule): dropped because one shell has one size, so the watching page stole it from the view doing the work.

## Watch out
Nothing was logged on the host for these refusals; the only trace is the browser's message. Uploads go over plain fetch, not the page WebSocket (`socketFetch.ts` skips `/api/app/upload`).

In the code: `RateLimiter::admit_at` in `src-tauri/src/modules/web_remote/app/audit.rs`, `Transfers::admit` and `too_busy` in `app/transfers.rs`, `withRetry`/`retryAfterMs` in `src/modules/web-remote/transfers/upload.ts`.
- Before this, a poll answer lost on a flaky network (a phone, a tailnet hiccup) dropped bytes for good, and the page rebuilt the terminal from the replay log. That garbled full-screen apps such as Claude Code, and it came with the "keystrokes not accepted" toast.
- Resume entries are split from acks when the request is decoded (`StreamRequest.resumes`). A pty id at or above 2^31 cannot be encoded; `ptyWire.ts` refuses it.

In the code: `OutputQueue::resume` (`pty/queue.rs`), `OutputCredit::rewind` (`pty/output.rs`), `RESUME_FLAG` and `decode_request` (`pty/wire.rs`), `apply_resumes` (`pty/hub.rs`), and `resume`/`gap`/`resumedFrom` in `PtyOutputHub.ts`. Tests: `a_response_lost_in_transit_is_sent_again_from_the_resume_offset`, `sent_bytes_stay_until_acknowledged_so_a_lost_response_is_sent_again`, and the "asks native to resend …" tests.
- Other `Webview`/`Window` getters (`bounds`, `position`, `size`, `is_visible`…) round-trip the main thread the same way. Keep them off any per-request or per-keystroke path.
- The cached URL feeds Tauri's local-URL capability check. That is only safe because nothing ever navigates a relay away from `remote-relay.html`.

In the code: `RELAY_URL` and `AppRelayHost::{open_relay, invoke}` in `src-tauri/src/modules/web_remote/app/sessions.rs`.
- Turning typing on in the monitor still takes the size, because one shell has one size; the `/app` or desktop pane takes it back when it gets the focus.

In the code: `canResize={typing && device.grant.input}` in `src/web/RemoteApp.tsx`; `fits` in `src/web/terminal/RemoteTerminal.tsx`.
