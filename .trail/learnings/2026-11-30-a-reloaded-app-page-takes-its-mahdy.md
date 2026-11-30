---
title: "A reloaded app page takes its own shells back by parking the relay's PTYs until the handoff commits"
author: Mahdy
date: 2026-11-30
branch: dydev
cost: { minutes: 115, tokens: 640621 }
id: l-2261f2e2
scope: repo
status: active
src: agent
touches:
  - "src-tauri/src/modules/web_remote/app/sessions.rs#create_or_reuse"
  - "src-tauri/src/modules/pty/mod.rs#park_prepare"
  - "src-tauri/src/modules/pty/mod.rs#take_parked"
  - "src-tauri/src/modules/pty/mod.rs#release_parked"
  - "src-tauri/src/modules/pty/handoff.rs#handoff_commit"
---

`create_or_reuse` in `src-tauri/src/modules/web_remote/app/sessions.rs` calls `RelayHost::park_relay` instead of `rescue_relay` when the same device replaces its own session. `park_prepare` (`src-tauri/src/modules/pty/mod.rs`) freezes each live terminal with `handoff::prepare_park` — a handoff whose `to` is its own host, because `Attachment::prepare` refuses `to == host` — and records the set in `PtyState.parked` before the detach. The relay window is destroyed right after, and `spares_destroyed_window` spares a `Detached` session only when its handoff id is the one parked for that label. The new page asks `remote_take_parked` at boot, attaches the set in one `pty_attach`, stamps the saved leaves and commits.

Keep the parked record until the handoff finishes. `take_parked` returns the set without removing it, and `release_parked` runs only from a successful `handoff_commit`/`handoff_rollback`. Removing the record at take reaps the shells on a second reload: the rebuilt relay's destroy finds no parked entry for the label. A page that attached but never committed leaves the session `Attaching`, which `park_prepare` skips, so `roll_back_uncommitted_park` first commits that attach back to the label (`handoff_rollback` treats an `Attaching` park as an already-retried rollback, since a park's target is its own host) and only rolls back `Preparing`/`Detached`.

Why: the relay label is stable per device, so a reload is the same owner and needs no other window; rescue made main's JavaScript the single point of failure, and on a headless host it never answered (15 s timeout, then fresh shells).

Tests in `src-tauri/src/modules/pty/mod.rs`: `a_taken_park_survives_a_reload_before_it_attaches`, `a_taken_park_that_attached_survives_a_reload_before_the_commit`, `finishing_a_park_releases_it_so_later_closes_are_ordinary`, `a_rolled_back_park_returns_to_the_label_and_is_no_longer_parked`.
