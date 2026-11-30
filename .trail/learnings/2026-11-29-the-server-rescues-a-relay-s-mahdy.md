---
title: "The server rescues a relay's shells, but main commits the handoff"
author: Mahdy
date: 2026-11-29
branch: dydev
cost: { tokens: 6000 }
id: l-d6ec166e
scope: repo
status: active
src: agent
touches:
  - src-tauri/src/modules/web_remote/app/sessions.rs
  - src/app/App.tsx
  - src/modules/spaces/lib/rescue.ts
---

## Decided
Before `SessionManager` closes a relay it calls `rescue_relay`: the server mints the handoff id, freezes the relay's live PTYs to `main` (`rescue_prepare` = prepare + detach) and emits `spaces:rescue` with the checkpoints. `main`'s frontend does the attach, hydration and commit, then answers `remote_rescue_done`. The commit belongs to the destination because the source page is gone. The server waits up to 15 s (`RESCUE_TIMEOUT`) and on timeout or error rolls the terminals back to the relay, then closes it exactly as before.

## Tried and ruled out
Closing first and letting main pull the shells afterwards: the relay's destroy reaps its PTYs. Making `sweep_expired` async: it runs on a plain reaper tick and its callers would need restructuring; it now returns labels and the reaper awaits `retire(label)`. Having main send the checkpoints back: they are frozen before the emit, so the event carries them.

## Watch out
Never hold the `sessions` mutex across `rescue_relay().await`; `create_or_reuse` and `take_device_labels` extract labels under the lock and drop the guards first. `close_for_device`/`close_all` are called from sync code, so they spawn `retire` on `tauri::async_runtime`; the reaper uses `retire_device` so it can await. Two rescues for one label can race: the second finds nothing Attached and emits an empty rescue, which main must treat as a no-op. `remote_rescue_done` is Native, so a browser can never fake a rescue.

In the code: src-tauri/src/modules/web_remote/app/sessions.rs `AppRelayHost::rescue_relay`, `RescueWaiters`, `SessionManager::retire`/`retire_device`; src/modules/spaces/lib/rescue.ts `planRescue`; src/app/App.tsx `adoptTabs` and the `spaces:rescue` listener.
