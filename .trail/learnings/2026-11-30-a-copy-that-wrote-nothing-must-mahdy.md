---
title: A copy that wrote nothing must not look like one
author: Mahdy
date: 2026-11-30
branch: dydev
cost: { minutes: 115, tokens: 642226 }
id: l-18f5ea9d
scope: repo
status: active
src: agent
touches:
  - "src/lib/clipboard.ts#copyWithCommand"
  - src/lib/clipboard.test.ts
  - src/modules/terminal/ghostty/useGhosttyTerminalSession.ts
---

`copyWithCommand` counted a `copy` event as fed even when `event.clipboardData` was null, so `execCommand("copy")` returning true looked like success while nothing was written; the old clipboard stayed and the next paste showed it. Claim success only after `setData`, then try the textarea fallback. The key path also swallowed the rejection; it now toasts "Copy failed", so a copy that wrote nothing can never look like one.

Why: a terminal's Ctrl+C is silent by design; the only feedback is the next paste, so a false success corrupts the user's clipboard without a trace.

Unconfirmed on the device: Android Chrome + mouse drag + Ctrl+C. The unit test locks the silent case; the user's paste on production is the proof.
