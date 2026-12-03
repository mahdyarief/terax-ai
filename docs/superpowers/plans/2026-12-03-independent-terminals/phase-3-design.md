# Phase 3 design: windows view, nothing hands off

Status: proposed, waiting for review. Nothing here is implemented.

Phase 2 made the process the owner of layouts and the monitor's list. Phase 3
does the same for the live stream: a window *views* PTYs instead of owning them,
so moving a space is a pointer change and a lost window has nothing to hand
over. Everything the handoff machinery exists for — rescue, park, prepare,
attach, rollback, corrections — disappears.

## Types and commands

`pty/hub.rs` already has both halves: `rebind` (deliver live output to a new
label) and resync-from-a-rebased-offset. Phase 3 exposes them as one attach:

```rust
#[tauri::command] async fn pty_view(webview: tauri::Webview, ids: Vec<u32>,
                                    replay: bool) -> Result<Vec<ViewCheckpoint>, String>;
#[tauri::command] async fn pty_view_drop(webview: tauri::Webview, ids: Vec<u32>);
```

```rust
pub struct ViewCheckpoint {   // one per PTY: where to start, what it looked like
    pub pty_id: u32,
    pub sequence: u64,
    pub replay: Vec<ReplayEvent>,  // snapshot + tail, or the tail only
    pub cols: u16,
    pub rows: u16,
}
```

`pty_view` replaces the label's entry for those PTYs (the previous view stops
receiving them) and returns each PTY's snapshot plus the tail of its replay log,
exactly as `stream.rs` does for a browser viewer. A PTY that is already held by
another view is re-bound, not re-spawned: nothing is destroyed, so there is no
prepared/detached/attaching phase and no checkpoint to hand over.

Ownership in `attachment.rs` becomes a *session* fact (one writer lease for
input, as today) plus a view set in the hub. The stream token still
authenticates the window's stream; it no longer decides who owns a shell.

Sizes: `pty_resize` is accepted from the space's current view — the view that
last sent input or took focus (tmux's `latest`). A browser monitor viewer stays
passive about size, as now.

Store: `view: label` replaces `hostWindowLabel` (read-both for one release).
`spaces_set_view(space_id, label)` writes it and announces `spaces:changed`.

## Events

| Event | Direction | Payload |
|---|---|---|
| `spaces:set-view` | process → window | `{ spaceId, view }` — added to `spaces:changed` as the `view` field; a window stops rendering a space whose view is not its label |
| `pty:view-ids` | process → window | `{ spaceId, ids }` — the PTYs the window should attach after a store change (or it can compute this from the layout it renders) |
| `spaces:changed` | process → all windows | unchanged: `{ spaceId, rev }` |

Deleted: `spaces:host-changed`, `spaces:rescue`, `spaces:rescue-failed`,
`spaces:reclaim-request`, `spaces:tabs-moved`, `spaces:tabs-attached`,
`spaces:window-ready`, `remote:rescue-done`, `remote:tab-action`'s onward hop to
a window (the process renders the store and each view attaches itself).

A move is: `spaces_set_view(space, "space-x")` → the old view drops the space on
the event, the new one renders it from the store and calls `pty_view`. If the
new view never calls `pty_view` within the transfer timeout (5 s), the store
puts `view` back to `main`. Nothing moved, so there is nothing to roll back.

## What gets deleted

Rust:

- `pty/handoff.rs` (prepare/commit/rollback), the `Preparing`/`Detached`/
  `Attaching` phases in `pty/attachment.rs`, the park table and `rescues` in
  `pty/mod.rs` (`park_prepare`, `take_parked`, `release_parked`,
  `roll_back_uncommitted_park`, `reclaim_attaching_parks`, `spares_destroyed_window`,
  `rescue_prepare`), and the handoff timing map.
- `web_remote/app/sessions.rs`: `RescueWaiters`, `rescue_relay`, `park_relay`,
  `discard_parked`, the rescue half of `retire_label`/`retire_labels`,
  `remote_take_parked`, `remote_rescue_done`.
- `lib.rs`: the `spaces:host-changed` emit in the Destroyed hook and the
  `CloseRequested` rescue; `cleanup_webview` keeps only "drop this label's
  views". App shutdown still kills every shell; a revoked device on a headless
  host still closes that device's shells explicitly (the one policy exception).
- Commands: `pty_prepare_handoff`, `pty_commit_handoff`, `pty_roll_back_handoff`,
  `pty_reclaim_*`, `remote_rescue_done`, `remote_take_parked`.

Frontend:

- `modules/terminal/lib/ptyHandoff.ts` (except `replayWithoutReplies`, which
  moves beside `pty_view`), `modules/spaces/lib/moveTabsAcrossWindows.ts`,
  `rescue.ts`, `windowReady.ts`, `handoff.ts`, `attachWaiter.ts`,
  `remoteSpaces.ts`' reclaim/`returnTo` logic, `modules/spaces/lib/parked.ts`,
  `sync.ts`'s `mergeSpacesByUpdatedAt` (no second writer to merge with).
- `App.tsx`: the rescue/reclaim/tabs-moved/tabs-attached/window-ready listeners,
  `assignHost`/`applyHostChanged`, the `hostWindowLabel` bookkeeping, the
  `returnTo` write on `/app` teardown.
- Types: `SpaceMeta.hostWindowLabel` → `view`, `SpaceMeta.returnTo` gone,
  `PtyAttachmentRef`, `PtyHandoffCheckpoint`, `SerializedNode.ptyAttachment`,
  `SerializedNode.ptyId`/`ptyInstance` (a restore no longer rescues).
- `docs/remote-serve.md`: the "what happens when the page goes away" section
  becomes one paragraph: the page was a view; closing it changed nothing.

## Replacement tests

Every behaviour the deleted code guarded. Left column is what is deleted, right
column is the test that must exist before the deletion lands.

| Deleted behaviour (test today) | Replacement |
|---|---|
| `rescue.test.ts`: a frozen PTY with no saved leaf still becomes a live tab | `hub.rs`: `a_new_view_attaches_an_unlisted_pty_from_its_snapshot` |
| `rescue.test.ts`: a rescued space is not also restored from disk (`l-2f62f509`) | `spaces/lib/boot.test.ts`: `a_space_is_rendered_once_from_the_store` — boot hydrates from the store only, so there is no second owner |
| `parked.test.ts`: a taken park outlives a reload before it attaches (2026-11-30) | `hub.rs`: `a_view_that_reloads_reattaches_the_same_ptys` — the PTYs were never parked, so the ids and their output are unchanged after a page reload |
| `handoff.test.ts`, `useTabs.transfer.test.ts`: tabs travel in an event and are attached by the receiver | `spaces/lib/move.test.ts`: `a_move_changes_the_view_and_no_tab_list` + `server.rs`: `a_set_view_moves_the_space_and_nothing_else` |
| `moveTabsAcrossWindows.test.ts`: rollback on a failed attach | `server.rs`: `a_view_that_never_attaches_falls_back_to_main` (the pointer reverts; no tabs are re-sent) |
| `attachWaiter.test.ts`, `windowReady.test.ts`: a window announces readiness before tabs are sent | gone with the send; `App.tsx`'s view attach is driven by the store change, and `a_late_window_boots_from_the_store` (boot test) covers a window that opens after the move |
| `pty/mod.rs`: `destroying_a_webview_closes_exactly_its_terminals` | `pty/mod.rs`: `destroying_a_webview_only_drops_its_views` (shells survive; the stream ends) |
| `pty/mod.rs`: `spares_destroyed_window` (a rescued window's shells survive) | delete: the shells always survive a window loss, which the test above asserts for every window |
| Phase 1's `CloseRequested` rescue | `lib.rs` test: `a_closed_space_window_leaves_its_shells_in_main` — the store's view is main and the PTYs are untouched |
| `sessions.rs` rescue-on-retire tests (`a_headless_close_rescues_into_main…`, `a_revoked_device_is_rescued…`) | `a_retired_relay_only_drops_its_views`; the headless-revoke policy test (`a_headless_revoke_closes_the_set`) stays |
| `crossWindowSync.test.ts` host-changed/tabs-moved merge | `spaces/lib/store.test.ts`: `two_windows_read_one_layout` (both windows project the same store after a change) |
| `remoteSpaces.test.ts` reclaim/`returnTo` | `spaces/lib/boot.test.ts`: `a_reloaded_page_views_the_spaces_it_had` |
| `pty/hub.rs` rebind/resync tests (`rebinding_an_entry_delivers_live_output_to_the_new_label`, `a_failed_pty_resyncs_and_delivers_again_from_the_rebased_offset`) | kept: they become the tests under `pty_view` |

## Order inside the phase

1. `pty_view`/`pty_view_drop` + hub tests (no behaviour change yet).
2. `view` in the store, `spaces_set_view`, read-both migration.
3. Windows render from the store (2c already made layouts store-driven) and
   attach by view; `/app` boots by viewing.
4. Delete the handoff machinery, one commit per module, each with its table row
   green.
5. `remote-serve.md` + a learning that replaces the rescue/park ones
   (`trail note --replaces`, with the user's yes).

## Risks

- The `CloseRequested` rescue is the one path a user sees today (Phase 1). It
  must be deleted only after step 3 works, or a window close would drop the
  space's view without anyone rendering it.
- Windows coverage: the PTY tests are `#[cfg(all(test, unix))]`. Add
  command-level tests for `pty_view` so the rule is exercised on Windows too.
- Backpressure is unchanged: a desktop view keeps the credit stream, a browser
  view keeps the replay-log path; only who is registered changes.
