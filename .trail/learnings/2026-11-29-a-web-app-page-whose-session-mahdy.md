---
title: A web-app page whose session died must reload itself; retrying with the old session never works
author: Mahdy
date: 2026-11-29
branch: dydev
cost: { minutes: 26, tokens: 353989 }
id: l-1f959abb
scope: repo
status: active
src: agent
touches:
  - src/web/runtime/main.ts
  - src/web/runtime/sessionRecovery.test.ts
  - src/web/runtime/sessionRecovery.ts
  - src/web/runtime/internals.test.ts
  - src/web/runtime/internals.ts
  - src/modules/terminal/lib/pty-bridge.ts
---

## Decided
- After terax-remote restarts, or a session expires, everything the page sends with its old session id gets 404 "Session not found.". That covers the callbacks stream, invokes, and the terminal's `/scheme/terax-pty/<session>/poll`. The only way back is a new session, which means a page reload, because callback ids restart on a new page.
- Recovery: a closed callbacks stream, an invoke 404, or a `/scheme/` 404 with that body starts the same routine. It probes `/api/me` with backoff from 1 s up to 10 s and reloads once the server answers. A page another tab took over (superseded) never auto-reloads.
- Verified live in Brave on 2026-11-29: after a restart the page reloaded itself one second after the server came back.
## Tried and ruled out
- Relying on EventSource's own retry: a browser closes an EventSource for good on any non-2xx answer, so the "Reconnecting" banner stayed up forever.
- Hooking only invoke: the terminal's output poll uses fetch on the scheme path. Its toast "Terminal output paused ... Retry" kept polling the dead session, so Retry could never work.
## Watch out
- The web runtime ships as `dist/remote-runtime.js`, built from `src/web/runtime/`, not inside the `web-*.js` app bundle. Grep that file to check what a deploy actually serves.
In the code: src/web/runtime/sessionRecovery.ts (createSessionRecovery, watchSchemeFetch, isSessionLost), src/web/runtime/main.ts (EventSource onerror, recoverSession), src/web/runtime/internals.ts (onSessionLost), src/modules/terminal/lib/pty-bridge.ts (the paused toast)
