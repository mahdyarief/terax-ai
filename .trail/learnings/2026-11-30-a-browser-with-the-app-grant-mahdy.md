---
title: "A browser with the app grant may delete another device, never itself"
author: Mahdy
date: 2026-11-30
branch: dydev
cost: { minutes: 12 }
id: l-b34e855b
scope: repo
status: active
replaces: l-f5f80b16
src: agent
touches:
  - src-tauri/src/modules/web_remote/server.rs
  - src/settings/sections/RemoteSection.tsx
---

## Decided
- The user explicitly loosened the earlier rule: a paired device with the `app` grant may delete ANOTHER device from a browser, through `POST /api/devices/forget {id}` in server.rs. It can never delete itself (403 "This device can't remove itself"), an unknown id is 404, and missing the app grant is 403.
- `remote_device_update`, `remote_device_revoke`, pairing and the listener stay `CommandClass::Native`, desktop-only. This is the only approved loosening.
- The route follows `tabs_action`: `same_client()` already ran in `post()`, then `caller()`, then the grant, then `devices.revoke` + `relay.close_for_device`, then `audit.record(..., "remote_device_forget", Control)`.
- UI: a browser shows Delete on rows other than "(this device)" behind a confirm naming the device; the desktop's Revoke became Delete with the same confirm, and its toast now fires after the command succeeds instead of before.

## Tried and ruled out
- Letting a device delete itself as a "sign out": the user asked for the opposite. Self-removal would also strand the page with a cookie it cannot clear from the server it just left.

## Watch out
- The new command still needs `same_client()`. The Rust test checks the missing `x-terax-remote` header returns 403 even with the app grant.
- Deleting must close the relay too, or the removed device's live browser session keeps its terminals until it reconnects.
