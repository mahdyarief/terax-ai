---
title: "A browser that pairs gets typing, tabs and the full app at once"
author: Mahdy
date: 2026-11-30
branch: dydev
cost: { minutes: 86, tokens: 418172 }
id: l-d90ea035
scope: repo
status: active
src: agent
touches:
  - src/modules/statusbar/StatusBar.tsx
  - src/modules/theme/prepaintSync.test.ts
  - src/web/RemoteApp.tsx
  - src/web/terminal/TypingBar.tsx
  - src/lib/coarsePointer.test.ts
  - src/lib/coarsePointer.ts
  - src/modules/statusbar/ResourceUsagePill.tsx
  - src/modules/web-remote/ModeSwitcher.tsx
  - src/modules/terminal/ghostty/gpu/WebGpuTerminalSurface.ts
  - src/modules/terminal/ghostty/selection/TerminalSelectionController.test.ts
---

## Decided
- The user chose that every new pairing gets the full grant (input, tabs and app), so a phone can open /app and type right after pairing. Before, a new device could only watch until someone granted it on the desktop, and on a headless host (aspirexc runs under xvfb) that meant stopping the service and editing the device store by hand.
- Only the pairing handler grants it. `DeviceStore::add` and `Grant::default()` stay all-off, so a stored device missing a field never gains access silently, and tests can still make a watch-only device.

## Watch out
- Pairing still needs a one-time code from the host, and the desktop can still narrow a device's grant. A browser still cannot change grants (`remote_device_update` stays Native).
- Devices paired before this keep the grant they had.

In the code: `Grant::ALL` in `src-tauri/src/modules/web_remote/devices.rs`; `pair()` in `src-tauri/src/modules/web_remote/server.rs`; test `pairing_sets_a_cookie_and_revoking_the_device_ends_its_access`; `docs/remote-serve.md`.
