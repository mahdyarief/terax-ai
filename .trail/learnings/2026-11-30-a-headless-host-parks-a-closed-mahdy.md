---
title: "A headless host parks a closed relay's shells for its device, and a revoke must park then discard them"
author: Mahdy
date: 2026-11-30
branch: dydev
cost: { minutes: 115, tokens: 642226 }
id: l-f64fdd23
scope: repo
status: active
src: agent
touches:
  - "src-tauri/src/modules/web_remote/app/sessions.rs#retire"
  - "src-tauri/src/modules/web_remote/app/sessions.rs#close_for_device"
  - "src-tauri/src/modules/web_remote/app/sessions.rs#retire_labels"
  - "src-tauri/src/modules/pty/mod.rs#close_parked"
  - "src-tauri/src/modules/web_remote/server.rs#devices_forget"
---

Under `--remote-serve` (`is_headless` in `src-tauri/src/modules/web_remote/mod.rs`) `SessionManager::retire` asks `RelayHost::parks_on_close` and parks the relay's live terminals for the device's own label instead of rescuing them into main, which nobody can see. The set waits for the device's next `/app`, a revoke, or the 12 h `SESSION_IDLE_TIMEOUT`; the TTL sweep closes it with `pty::close_parked`, because a rollback would return the shells to a relay window that no longer exists. A desktop keeps the 60 s rescue to main.

Every revoke path (`remote_device_revoke`, `remote_device_update` with the `app` grant turned off, and `devices_forget` in `src-tauri/src/modules/web_remote/server.rs`) goes through `SessionManager::close_for_device`. It must run the same disposition as `retire_device` — park, close, then `discard_parked(relay_label(device_id))` — via `retire_labels`; calling `rescue_relay` directly moves a revoked device's shells into main on a headless host instead of closing them. The discard must run even when no live session is left, because the device may have parked its shells in an earlier disconnect.

Why: a shell kept for a window nobody can reach leaks, and a revoked device must not keep running shells its user can no longer see or reach.

Tests in `src-tauri/src/modules/web_remote/app/sessions.rs`: `a_headless_revoke_parks_and_then_closes_the_set`, `a_headless_revoke_on_the_command_path_parks_and_discards_instead_of_rescuing`.
