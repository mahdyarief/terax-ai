---
title: "A browser page must never reuse the previous page's app session"
author: Mahdy
date: 2026-11-28
branch: dydev
cost: { minutes: 1, tokens: 1477 }
id: l-0ba1b7ba
scope: repo
status: active
src: agent
touches:
  - src/web/runtime/main.ts
  - src/web/relay/main.ts
  - src-tauri/src/modules/web_remote/app/sessions.rs
---

## Decided
Every load of /app opens a new session; only EventSource reconnects inside one page keep it. The new session replaces the device's relay window, which closes with everything the old page registered.

## Tried and ruled out
Reusing the session id saved in sessionStorage across reloads and navigations. The relay keeps the old page's event listeners, and the new page's callback ids restart at 1 in the same registration order, so the old listeners call the new page's handlers. Every event ran once per earlier page: on aspirexc a 2-tab space came back from the monitor as 4, then 12 (handoffs hydrated twice, then three times). The old page's shells also stayed alive in the relay with nobody to show them.

## Watch out
Anything that keeps a relay alive across page loads must first drop its listeners, or give callback ids a per-page namespace that the relay can filter.

In the code: src/web/runtime/main.ts (bootstrap), src/web/relay/main.ts (forwards any unknown callback id to remote_relay_push), src-tauri/src/modules/web_remote/app/sessions.rs (create_or_reuse).
