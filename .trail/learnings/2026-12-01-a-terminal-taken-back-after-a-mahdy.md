---
title: A terminal taken back after a reload must keep its reader and its hub entry, or it runs commands and shows nothing
author: Mahdy
date: 2026-12-01
branch: dydev
cost: { minutes: 90, tokens: 0 }
id: l-5e0a81d7
scope: repo
status: active
src: agent
touches:
  - "src-tauri/src/modules/pty/mod.rs#cleanup_webview"
  - "src-tauri/src/modules/pty/hub.rs#RemoveWebview"
  - src-tauri/src/lib.rs
---

## Decided
- A relay window's page load no longer resets PTY state (`on_page_load` in `lib.rs` skips labels for which `is_remote_relay_label` is true). The relay's own page hosts no terminal view; the browser page does, and its reload is handled by parking.
- `Command::RemoveWebview` carries `keep`: the ids of the window's terminals that outlive it. `cleanup_webview` fills it with the sessions `spares_destroyed_window` spares, and the hub keeps their entries, detached.
- A page load (`CleanupReason::Navigation`) also spares those sessions instead of closing their output.

## Tried and ruled out
- Looking for the cause in the browser: a page cut off for 100 s or frozen for 90 s still took input, and the connection limit (see the six-connections learning) stops every terminal, not one.
- Checking a reload by "does the typed command run". It always did. The test that showed the bug compared what the screen showed with what was typed.
- Sparing parked sessions in the Navigation cleanup alone: the readers still ended, because the relay's page-load event arrives after the new page has taken and attached them, when they are no longer parked.

## Watch out
- Symptom on aspirexc: after reloading `/app`, old terminals looked frozen ("cannot type"), a new tab worked, and the host log had no line at all. Commands typed into the old terminal did run; their output appeared only as replayed history after the next reload.
- Two separate things killed the output, both silent:
  1. The rebuilt relay window loads `remote-relay.html` under the same label, `on_page_load` called `reset_webview`, and that closed the output of every session hosted by the label. On Unix a closed queue ends the reader thread for good. The process then had 4 `terax-pty-writer` threads and 1 `terax-pty-reader`.
  2. Destroying the old relay sent `RemoveWebview`, and the hub dropped every entry with that label. A parked session keeps the relay as its host, and an entry is registered once at spawn and only relabelled by `RebindEntry`, so the later attach had nothing to rebind.
- To check a live host: `cat /proc/<terax pid>/task/*/comm | sort | uniq -c | grep pty`. Readers and writers must be equal in number.
- The reader thread exits without a log line when its queue is closed.

In the code: `cleanup_webview` and `spares_destroyed_window` in `src-tauri/src/modules/pty/mod.rs`; `Command::RemoveWebview` in `src-tauri/src/modules/pty/hub.rs`; `on_page_load` in `src-tauri/src/lib.rs`; tests `removing_a_webview_keeps_the_terminals_that_outlive_it` and `parked_terminals_survive_the_relay_destroy_and_only_their_label_takes_them`.
