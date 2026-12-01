---
title: A browser page on /app could not write to the host log, so its failures left no trace
author: Mahdy
date: 2026-11-30
branch: dydev
cost: { minutes: 35, tokens: 0 }
id: l-b7a94c21
scope: repo
status: active
src: agent
touches:
  - "src-tauri/src/modules/web_remote/app/policy.rs#plugin_class"
  - src/lib/reportError.ts
  - src/components/AppErrorBoundary.tsx
  - src/main.tsx
---

## Decided
- `plugin:log|log` is allowed for a browser page with the app grant (class Read in the remote policy, so the body is capped at 64 KB). Every other action of the log plugin stays refused.
- The app has one last error boundary at its root, and it logs uncaught errors and unhandled rejections to Terax.log, at most 30 per page load.

## Tried and ruled out
- Reading the host log to explain a blank `/app` page: nothing was there. The whole `log` plugin was classed Native, which is refused for browsers with 403, so no frontend line from a browser page ever reached Terax.log.

## Watch out
- Only editor tabs had an error boundary. A render error anywhere else unmounts the whole React tree: a blank page with no message.
- In `tauri dev`, `/app` on the web remote serves the built `dist/`, not Vite. Run `pnpm build` before a live check of a frontend change on Terax Dev.
- The first real line it caught was an unhandled `pty_resize: not the active attachment` rejection, from the attach-time replay resize in `pty-bridge.ts` (the `void invoke("pty_resize")` inside `applyReplayEvents`).

In the code: `src/components/AppErrorBoundary.tsx`, `src/lib/reportError.ts`, `src/main.tsx`, `plugin_class` in `src-tauri/src/modules/web_remote/app/policy.rs`.
