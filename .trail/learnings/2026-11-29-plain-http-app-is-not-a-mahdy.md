---
title: "Plain-HTTP /app is not a secure context, so browser APIs that need one are missing there"
author: Mahdy
date: 2026-11-29
branch: dydev
cost: { minutes: 12, tokens: 131177 }
id: l-60a24450
scope: repo
status: active
src: agent
touches:
  - docs/superpowers/plans/2026-11-29-web-app-transfers/plan.md
  - src/lib/randomId.test.ts
  - src/lib/randomId.ts
  - src/modules/settings/store.ts
  - src/modules/theme/bgImageStore.ts
  - src/modules/theme/themeFiles.ts
  - src/settings/sections/ModelsSection.tsx
  - src-tauri/src/modules/web_remote/app/upload.rs
  - src/modules/explorer/FileExplorer.tsx
  - docs/superpowers/plans/2026-11-29-web-app-transfers/stage-e-checklist.md
---

## Decided
- /app is served over http:// on a LAN or tailnet, so it is not a secure context. `crypto.randomUUID` and `navigator.clipboard` are undefined there, while the desktop webview has both. Use `randomId()` from `src/lib/randomId.ts`, which falls back to `crypto.getRandomValues` (that one works everywhere).
- Found in stage E: the preferences loader called `crypto.randomUUID()` on every load without stored custom endpoints, so each /app page load threw.
## Tried and ruled out
- Serving /app over HTTPS to get a secure context: a tailnet IP has no certificate, and the server is meant to bind to plain http on the tailscale address.
## Watch out
- Unit tests run in Node, where `crypto.randomUUID` exists, so they never catch this. Check new browser-API calls against the http:// case, the same way the paste fix did for `navigator.clipboard`.
In the code: src/lib/randomId.ts, src/modules/settings/store.ts (customEndpoints migration), src/modules/theme/themeFiles.ts, src/modules/theme/bgImageStore.ts, src/settings/sections/ModelsSection.tsx
