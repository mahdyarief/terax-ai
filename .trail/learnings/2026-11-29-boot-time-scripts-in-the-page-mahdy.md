---
title: "Boot-time scripts in the page head must be files, never inline"
author: Mahdy
date: 2026-11-29
branch: dydev
cost: { minutes: 54, tokens: 350796 }
id: l-4bcdd304
scope: repo
status: active
src: agent
touches:
  - index.html
  - public/theme-boot.js
  - src-tauri/src/modules/web_remote/http_rules.rs
  - src-tauri/src/modules/web_remote/app/download.rs
  - src-tauri/src/modules/web_remote/app/upload.rs
  - src-tauri/src/lib.rs
  - src-tauri/src/modules/pty/hub.rs
  - src-tauri/src/modules/pty/mod.rs
  - src-tauri/src/modules/web_remote/app/policy.rs
  - src/modules/terminal/ghostty/useGhosttyTerminalSession.ts
---

## Decided
- Anything that must run before first paint (the boot screen picking dark or light) lives in a file under `public/` and is loaded with a classic `<script src>` in `<head>`. Both the desktop CSP (`tauri.conf.json`) and the `/app` CSP (`web_remote/http_rules.rs` `CSP`) are `script-src 'self'`, which refuses inline scripts.
- A new root-level public file must also be listed in `PUBLIC_FILES` in `http_rules.rs`, or `/app` answers 404 for it.

## Tried and ruled out
- An inline `<script>` in `index.html`: it never ran under either CSP, silently. The boot screen fell back to the OS colour scheme, so a dark Terax theme on a light-mode OS flashed white on every load. Nothing logs it except the browser console's CSP report.
- Loosening the CSP with `'unsafe-inline'` or a hash: not wanted; a file costs nothing.

## Watch out
- Vite processes only `type="module"` scripts, and modules are deferred, so they may run after the first paint. That is why the theme pick is a plain file in `public/`, not a bundled module.

In the code: `public/theme-boot.js`, `index.html`, `src-tauri/src/modules/web_remote/http_rules.rs` (`PUBLIC_FILES`).
