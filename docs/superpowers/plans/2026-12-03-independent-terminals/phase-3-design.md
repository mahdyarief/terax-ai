# Phase 3 design: windows view, nothing hands off

Status: approved by the user 2026-12-04, after an update to match the code
as 2c left it (see "What 2c already changed"). Implementation follows
plan.md Tasks 3.1–3.7; 3.1 (`pty_view`), 3.2 (the view's lease decides input, size and close) 3.3 (a move is `spaces_set_view`) 3.4 (a window's loss drops only its views) 3.5 (`/app` boots by viewing) and 3.6 (the handoff machinery deleted) are in.

Phase 2 made the process the owner of layouts and the monitor's list. Phase 3
does the same for the live stream: a window *views* PTYs instead of owning them,
so moving a space is a pointer change and a lost window has nothing to hand
over. Everything the handoff machinery exists for — rescue, park, prepare,
attach, rollback, corrections — disappears.

## What 2c already changed

Phase 2c landed after this note was first written. What it means here:

- **Layouts are store-driven.** A window sends its tab edits as
  `spaces_apply` ops (`spaceSync.ts`, `planNextOp`) and lays every store
  change back onto its screen with `projectStoreChange`. A window that starts
  showing a space therefore only needs the store; nothing has to send it tabs.
- **Leaves record their shell.** `SetLeaf` writes `ptyId`/`ptyInstance` (and
  `cwd`) per pane into the store. The monitor attaches by it and the planner
  matches closed panes by it. Phase 3 keeps both fields: they are how a new
  view knows which PTY each pane shows. A leaf whose `ptyInstance` is this
  process run's is *viewed* (`pty_view`); any other leaf (a previous run, a
  shell that ended) starts a fresh shell, as a restore does today.
- **Ids.** Tab ids are process-wide: `Open` keeps the caller's id when it is
  free and mints one otherwise, and the store renumbers every stored tab at
  load above every window's block (`renumber_tab_ids`). Leaf ids stay
  window-local and are never stored, so a view gives each pane its own leaf
  id and finds the PTY by depth-first position.
- **Handoff stop-gaps 2c added** go with the handoff: `departedTabs.ts`, the
  ids that `serializeTabsForHandoff` carries, and the receiver's
  `MoveToSpace` of a handed-off tab (`storeSpaceOf` in `planNextOp`). The
  `storeSpaceOf` branch itself stays: moving a tab to another space inside one
  window still sends `MoveToSpace`.
- **Which spaces a window syncs** is `SpaceSync.hosted()`, the spaces whose
  host is the window's label. In Phase 3 that becomes the spaces whose `view`
  is the label, and a space that stops being the window's view is dropped
  from its screen without closing its shells.

## Types and commands

`pty/hub.rs` already has both halves: `rebind` (deliver live output to a new
label) and resync-from-a-rebased-offset. Phase 3 exposes them as one attach:

```rust
#[tauri::command] async fn pty_view(webview: tauri::Webview, ids: Vec<u32>,
                                    replay: bool) -> Result<Vec<ViewCheckpoint>, String>;
#[tauri::command] async fn pty_view_drop(webview: tauri::Webview, ids: Vec<u32>);
```

`ViewCheckpoint` is the payload `pty_attach` already returns
(`PtyReplayPayload` in the frontend: `ptyId`, `cols`, `rows`, `attachToken`,
`leaseEpoch`, `streamOffset`, `events`), so a view rebuilds its terminal with
the code a handoff target uses today. The fresh token and epoch are the
view's lease: writes and resizes from the previous view are refused from then
on, and `pty_close` from a webview is refused unless that webview holds the
PTY, so a window that lost a space cannot kill its shells while it tidies up.
`replay` was dropped from the signature: a view always starts from the
snapshot.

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

Store: `view: label` replaces `hostWindowLabel` (read-both for one release:
`spaces_set_view` writes both fields, readers take `view` first). The space
list's on-disk shape is otherwise unchanged. `spaces_set_view(space_id,
label)` writes it and announces `spaces:changed`.

Web-remote policy: `pty_view`, `pty_view_drop` and `spaces_set_view` are
classified `Control`, the class `pty_attach` and `spaces_apply` have today, so
a browser needs the same `app` grant as now. The handoff commands leave the
table with their code. Pairing, grants, Host/Origin checks and CSP do not
change.

## Events

| Event | Direction | Payload |
|---|---|---|
| `spaces:set-view` | process → window | `{ spaceId, view }` — added to `spaces:changed` as the `view` field; a window stops rendering a space whose view is not its label |
| `spaces:changed` | process → all windows | unchanged: `{ spaceId, rev }` |

`pty:view-ids` was dropped: a window computes the PTYs to view from the
layout it renders.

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
  `departedTabs.ts` and its calls in `useTabs.ts`, `serializeTabsForHandoff`
  and `stampHandoffAttachments` in `serialize.ts`,
  `remoteSpaces.ts`' reclaim/`returnTo` logic, `modules/spaces/lib/parked.ts`,
  `sync.ts`'s `mergeSpacesByUpdatedAt` (no second writer to merge with).
- `App.tsx`: the rescue/reclaim/tabs-moved/tabs-attached/window-ready listeners,
  `assignHost`/`applyHostChanged`, the `hostWindowLabel` bookkeeping, the
  `returnTo` write on `/app` teardown.
- Types: `SpaceMeta.hostWindowLabel` → `view`, `SpaceMeta.returnTo` gone,
  `PtyAttachmentRef`, `PtyHandoffCheckpoint`, `SerializedNode.ptyAttachment`.
  `SerializedNode.ptyId`/`ptyInstance` **stay** (see "What 2c already
  changed").
- `docs/remote-serve.md`: the "what happens when the page goes away" section
  becomes one paragraph: the page was a view; closing it changed nothing.

## Replacement tests

Every behaviour the deleted code guarded. Left column is what is deleted, right
column is the test that must exist before the deletion lands.

| Deleted behaviour (test today) | Replacement |
|---|---|
| `rescue.test.ts`: a frozen PTY with no saved leaf still becomes a live tab | `hub.rs`: `a_new_view_attaches_an_unlisted_pty_from_its_snapshot` |
| `rescue.test.ts`: a rescued space is not also restored from disk (`l-2f62f509`) | `spaces/lib/useSpacesBoot.test.ts`: `a_space_is_rendered_once_from_the_store` — boot hydrates from the store only, so there is no second owner |
| `parked.test.ts`: a taken park outlives a reload before it attaches (2026-11-30) | `hub.rs`: `a_view_that_reloads_reattaches_the_same_ptys` — the PTYs were never parked, so the ids and their output are unchanged after a page reload |
| `handoff.test.ts`, `useTabs.transfer.test.ts`: tabs travel in an event and are attached by the receiver | `spaces/lib/move.test.ts`: `a_move_changes_the_view_and_no_tab_list` + `server.rs`: `a_set_view_moves_the_space_and_nothing_else` |
| `moveTabsAcrossWindows.test.ts`: rollback on a failed attach | `server.rs`: `a_view_that_never_attaches_falls_back_to_main` (the pointer reverts; no tabs are re-sent) |
| `attachWaiter.test.ts`, `windowReady.test.ts`: a window announces readiness before tabs are sent | gone with the send; `App.tsx`'s view attach is driven by the store change, and `a_late_window_boots_from_the_store` (`useSpacesBoot.test.ts`) covers a window that opens after the move |
| `pty/mod.rs`: `destroying_a_webview_closes_exactly_its_terminals` | `pty/mod.rs`: `destroying_a_webview_only_drops_its_views` (shells survive; the stream ends) |
| `pty/mod.rs`: `spares_destroyed_window` (a rescued window's shells survive) | delete: the shells always survive a window loss, which the test above asserts for every window |
| Phase 1's `CloseRequested` rescue | `lib.rs` test: `a_closed_space_window_leaves_its_shells_in_main` — the store's view is main and the PTYs are untouched |
| `sessions.rs` rescue-on-retire tests (`a_headless_close_rescues_into_main…`, `a_revoked_device_is_rescued…`) | `a_retired_relay_only_drops_its_views`; the headless-revoke policy test (`a_headless_revoke_closes_the_set`) stays |
| `crossWindowSync.test.ts` host-changed/tabs-moved merge | `spaces/lib/spaceSync.test.ts`: `two_windows_read_one_layout` (both windows project the same store after a change) |
| `spaceSync.test.ts`/`projection.test.ts` departed-tab cases (2c) | `spaceSync.test.ts`: `a_space_that_leaves_the_window_is_dropped_without_closing_its_shells` |
| `remoteSpaces.test.ts` reclaim/`returnTo` | `spaces/lib/useSpacesBoot.test.ts`: `a_reloaded_page_views_the_spaces_it_had` |
| `pty/hub.rs` rebind/resync tests (`rebinding_an_entry_delivers_live_output_to_the_new_label`, `a_failed_pty_resyncs_and_delivers_again_from_the_rebased_offset`) | kept: they become the tests under `pty_view` |

## Order inside the phase

1. `pty_view`/`pty_view_drop` + tests (no behaviour change yet).
2. `view` in the store, `spaces_set_view`, read-both migration.
3. Windows render from the store (2c already made layouts store-driven) and
   attach by view; `/app` boots by viewing.
4. Delete the handoff machinery, one commit per module, each with its table row
   green.
5. `remote-serve.md` + a learning that supersedes the rescue/park ones. It is
   saved without `--replaces` until the user says yes; the learnings it
   supersedes are listed in the commit.

## Risks

- The `CloseRequested` rescue is the one path a user sees today (Phase 1). It
  must be deleted only after step 3 works, or a window close would drop the
  space's view without anyone rendering it.
- Windows coverage: the PTY tests are `#[cfg(all(test, unix))]`. Add
  command-level tests for `pty_view` so the rule is exercised on Windows too.
- Backpressure is unchanged: a desktop view keeps the credit stream, a browser
  view keeps the replay-log path; only who is registered changes.
