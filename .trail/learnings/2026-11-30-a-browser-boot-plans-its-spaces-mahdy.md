---
title: "A browser boot plans its spaces once, so a rescue that lands later leaves dead tabs"
author: Mahdy
date: 2026-11-30
branch: dydev
cost: { minutes: 25, tokens: 187927 }
id: l-bf1c696c
scope: repo
status: active
src: agent
touches:
  - src/app/App.tsx
  - src/modules/spaces/lib/remoteSpaces.ts
  - src/modules/terminal/TerminalPane.tsx
  - src/modules/terminal/TerminalStack.tsx
---

## Decided
- The /app page re-runs planRemoteSpaces on every spaces-registry change, not once at boot (`createRemoteSpacesPlanner` in remoteSpaces.ts, wired in App.tsx). A space is asked for once while its reclaim is in flight; a page creates its own space at most once; the 20 s fallback stays.
- When a rescue moves a space away from the window that still shows it (`SPACE_HOST_CHANGED_EVENT`, reason `rescue`, previous host == this label), the page detaches that space's tabs. They were dead terminals whose PTYs now live in main.
- A terminal pane with no attached PTY shows a "Connecting terminal…" overlay; after 10 s it offers "Bring terminals back" (space hosted elsewhere, via a page-registered handler in spaces/lib/bringBack.ts) or "Retry". Ghostty input drops keys while `session.pty` is null so nothing queues invisibly.

## Why the blank terminal happened
A device's relay window label (`remote-<device id>`) is shared by a reload or a second tab. The new page booted, planned against a registry where its space still named the old relay as host, and got "create own space" (or a headless reclaim). The server's `rescue adopted from=remote-…` then moved that space to main and wrote `returnTo = remote-<device id>` — after the page had planned. Nothing asked again, so the page kept the tabs it had attached before, whose PTYs were frozen and committed to main. Typing went to detached sessions; only a reload re-ran the plan, and its toast ("Bringing <space> back…") came from that re-plan.

## Tried and ruled out
- Detaching tabs on every host change: the source window emits `spaces:host-changed` before its own tabs are detached in a normal handoff, so a blanket rule would empty the handoff. Only `reason == rescue` loses tabs without a handoff.
- Creating a space immediately after that detach: the rescue writes `returnTo` right after `assignSpaceToWindow`, so the follow-up registry change does the reclaim instead; the subscription covers it.

## Watch out
- `setReturnTo` only emits `terax:space-meta-changed`; App's `refreshRegistry` is what brings the change into the page. Re-planning must hang off the store, not a timer.
- The overlay's `connecting` comes from `subscribePtyChanges` + `ghosttyPtyIdForLeaf`, so it also covers a resync, not just the first spawn.
