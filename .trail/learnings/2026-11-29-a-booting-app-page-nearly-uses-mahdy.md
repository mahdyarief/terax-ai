---
title: "A booting /app page nearly uses up its invoke rate limit, so the browser retries refused commands"
author: Mahdy
date: 2026-11-29
branch: dydev
cost: { minutes: 6, tokens: 29065 }
id: l-3a0b98c6
scope: repo
status: active
src: agent
touches:
  - src/modules/web-remote/publishTabs.test.ts
  - src/modules/web-remote/publishTabs.ts
  - src/modules/spaces/lib/assignHost.test.ts
  - src/modules/spaces/lib/crossWindowSync.test.ts
  - src/modules/spaces/lib/crossWindowSync.ts
  - src/modules/spaces/lib/useSpaces.ts
  - src/web/runtime/internals.test.ts
  - src/web/runtime/internals.ts
  - src-tauri/src/modules/web_remote/app/audit.rs
---

## Decided
- The browser runtime retries an invoke the server refused with 429 "Too many
  commands", with backoff for just over the 10 s window. A refused call does
  not count against the limit, so the retry gets through.
- The limit itself (120 calls per 10 s per device) stays as it is.

## Tried and ruled out
- Blaming a publish race for the monitor listing a departed page's tabs twice.
  Serializing publishes did not fix it; tracing the network showed the empty
  publish was refused with 429.

## Watch out
- A /app page sends about 110 invokes while booting (42 of them event listens),
  so anything it does within the first ~10 s, such as the Monitor switcher's
  handoff, crosses the limit. Before the retry, the registry write
  (`plugin:store|set`), cross-window emits and the tab publish were dropped
  without an error anyone saw.
- Other 429s (too many sessions) must not be retried.

In the code: src/web/runtime/internals.ts (fetchImpl, RATE_LIMIT_RETRY_DELAYS_MS),
src-tauri/src/modules/web_remote/app/audit.rs (RATE_MAX_CALLS).
