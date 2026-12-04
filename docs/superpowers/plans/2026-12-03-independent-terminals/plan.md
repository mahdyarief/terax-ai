# Independent terminals: the process owns shells and tabs, every window is a view

> **For agentic workers:** implement phase by phase, task by task. Each task is one commit on `dydev`, test first where it adds behaviour. Steps use checkbox (`- [ ]`) syntax for tracking. Never restart a running `terax-remote` mid-work.

**Goal:** A terminal lives as long as its shell does, whatever happens to the windows that show it. Desktop windows, the browser `/app` and the monitor only display a space and send input or commands. Closing, reloading or losing any of them never stops, hides or strands a shell. Moving a space between windows changes who shows it; no shell moves, so nothing can roll back.

**Status (2026-12-04):** Phase 0 committed (`58f17b30`). Phases 1, 2a and 2b done, Phase 2 is done and Phase 3 is under way (3.1–3.5 in): 2c.1 (the mutation commands, with the `SetLeaf`/`Patch` amendment), 2c.2 (windows project the store) and 2c.3 (no per-window persistence) are in. 3 and 4 remain; 2c and 3 have design notes (`phase-2c-design.md`, `phase-3-design.md`; the Phase 3 note was updated to the code after 2c and approved by the user on 2026-12-04).

## Why the current model keeps breaking

Three things are owned by a window today:

| What | Where | Consequence |
|---|---|---|
| Every PTY has one host window, with a lease token and epoch | `src-tauri/src/modules/pty/attachment.rs` (`Attachment`), checked in `pty/mod.rs` | A destroyed host reaps its shells (`cleanup_webview`, `pty/mod.rs:291`) unless they are frozen for a handoff or parked. |
| A space's tab list and pane tree live in the hosting window's memory | `src/modules/tabs/lib/useTabs.ts`; saved by that window only (`src/modules/spaces/lib/useSpacePersistence.ts`, 3 s debounce, 1 s in a browser) into `terax-spaces.json` (`state:<spaceId>`) | Nobody else knows a space's tabs while it is shown; a window that dies takes the last seconds of layout with it. |
| The monitor sees only what windows publish | `src/modules/web-remote/publishTabs.ts` → `TabRegistry` (`src-tauri/src/modules/web_remote/tabs.rs`) | A space no window shows (a parked one) is invisible. Tab ids are per window, so every monitor action must name the window. |

So moving a space is a 5-step transaction across two frontends (prepare → detach → attach → commit, or rollback; `pty/handoff.rs`, `src/modules/terminal/lib/ptyHandoff.ts`, `src/modules/spaces/lib/moveTabsAcrossWindows.ts`) with tabs shipped in events, plus repairs for every way a window can vanish mid-move: rescue (`spaces:rescue`, `rescue.ts`), parking for reloads, `returnTo`, reclaim requests, `windowReady`, corrections (`rolledBack`). Every move bug since 2026-11-17 sat on one of those seams (see the learnings under `.trail/learnings/2026-11-1[78]-*`, `2026-11-29-*`, `2026-11-30-*`).

The target already exists in one place: the monitor's terminal viewer (`src-tauri/src/modules/web_remote/stream.rs`) reads the session's replay log and types through the session's ordered writer queue without taking the lease. Watching costs the shell nothing and needs no handoff. This plan makes every window work that way.

## Target model

- **The Terax process owns** every shell (already true of the process; not of the bookkeeping) and every space's tab list and pane tree.
- **A window is a view.** It subscribes to one space (or, for main, several), renders the tabs from the process's store, attaches its terminal stream to the PTYs it shows, and sends input and commands.
- **A space has at most one designated view** (`view: label`, replacing `hostWindowLabel`). With none, main shows it. Moving a space sets `view`.
- **A shell ends only** when its process exits, its tab is closed on purpose, or Terax quits. One policy exception stays: a revoked device's shells on a headless host are closed (nobody at the machine could close them).
- **Size:** one PTY, one size. The view that last sent input or took focus sets it (tmux's `latest`). Browser monitor viewers stay passive about size, as now.

What stays window-local, on purpose: dirty editor buffers, AI diff tabs and private terminals. They cannot be shown in two places without merging state, so they keep today's rule (they do not travel; a move re-homes or refuses). The store records that they exist so the monitor can list them, but not their content.

## Phase 0: a closed browser page's shells go to main on every host (done, uncommitted)

- [x] `retire` rescues a relay into main on a headless host too; reload still parks for the same label; headless revoke parks, closes, discards (`src-tauri/src/modules/web_remote/app/sessions.rs` `retire_label`/`retire_labels`).
- [x] The 12 h parked TTL is gone (`pty/mod.rs` `expire_parked_after` removed).
- [x] The bring-back toast no longer claims the host "refused" (`spaceTransfers.ts`, `App.tsx` `handleBringSpaceToWindow`).
- [x] `docs/remote-serve.md` describes the new lifetime; learning saved.
- [x] Commit and push (`58f17b30`); deploy is the user's call.

## Phase 1: no window close ever kills a shell

Today a desktop space window (`space-<id>`) that closes reaps its PTYs (`cleanup_webview`), and main restores that space's tabs from disk as **new** shells (`lib.rs` Destroyed hook emits `spaces:host-changed` with `reason: window-closed`; App.tsx restores from disk). That is the last path where a window takes shells with it.

Approach: reuse the relay rescue, which is already generic over the label (`AppRelayHost::rescue_relay` in `sessions.rs` calls `pty::rescue_prepare(state, label, "main", handoff)`; main adopts via the `spaces:rescue` listener and answers `remote_rescue_done`).

- [x] **Task 1.1: rescue before a space window closes.** In `src-tauri/src/lib.rs`, on `WindowEvent::CloseRequested` for a `space-*` label: prevent the close, flush that window's layout (emit a flush request the window answers, or rely on Task 1.2), run the same rescue as a relay (extract the body of `AppRelayHost::rescue_relay` into a function both call), then close the window. The Destroyed hook's `cleanup_webview` already spares shells detached for main (`spares_destroyed_window`).
  - Test (Rust, `pty/mod.rs` tests): destroying a window whose shells were rescued for `main` keeps them; existing `destroying_a_webview_closes_exactly_its_terminals` still passes for a window that was not rescued.
- [x] **Task 1.2: the layout is current when the rescue runs.** `planRescue` (`src/modules/spaces/lib/rescue.ts`) matches frozen PTYs against the saved layout. A tab opened in the last debounce window is missing from disk. Either flush on `beforeunload`/close request (`useSpacePersistence` already has `flushNow`), or let `planRescue` give an unmatched frozen PTY its own tab (check what `mergeMissingSpaces` does first; prefer the existing path).
  - Test (vitest, `rescue.test.ts`): a frozen PTY with no saved leaf still becomes a live tab, never a closed shell.
- [x] **Task 1.3: the cold restore becomes the fallback only.** The `reason: window-closed` restore in App.tsx runs only when the rescue timed out or failed (the server already rolls back on `RESCUE_TIMEOUT`; then the destroy reaps as before). Keep the "one restore owner per scenario" rule from learning `l-2f62f509`: a rescued space must not also be restored from disk.
- [x] **Task 1.4: docs and learning.** `docs/` on window close: "closing a space window returns the space to main with its shells running".

**Done when:** closing a desktop space window with a running `top` and a busy agent shows the same processes, scrollback and blocks in main within a second, and the monitor never loses the tabs. App quit still kills everything.

**Verified in the app:** no. The tests and the docs are in; nobody has closed a `space-*` window under Terax Dev and watched the `top` arrive in main. The log does show a relay's close rescuing into main (`a headless close rescues into main…` covers the same code path), but that is the relay label, not a `space-*` window.

**Deletes:** nothing yet; this phase makes every window-loss path the same path.

## Phase 2: the tab list moves into Rust

The process becomes the single writer and source of truth for spaces and their tabs. Done in three steps so each ships on its own.

### 2a. One writer for `terax-spaces.json`

- [x] **Task 2a.1: a Rust `spaces` store.** New module `src-tauri/src/modules/spaces/` owning `terax-spaces.json` with today's keys (`spaces`, `activeId`, `activeIdByWindow`, `state:<id>`), so no migration is needed yet. Load at startup; write debounced and atomically (temp file + rename).   Commands: `spaces_load`, `spaces_save_meta`, `spaces_save_tabs(space_id, SpaceState)`, plus `spaces_save_active(id, window?)` and `spaces_delete_tabs(space_id)`: the active ids and the tab delete are separate writes, and a read-modify-write in JS would let two windows drop each other's entries. Add `version: 1` on first write.
  - Pure tests: round-trip of a real file shape; a corrupt file is moved aside, never overwritten silently.
- [x] **Task 2a.2: the frontend writes through commands.** `src/modules/spaces/lib/store.ts` swaps `LazyStore` for the commands; signatures stay, so `useSpaces` and `useSpacePersistence` do not change. Browser `/app` already proxies invokes.
- [x] **Task 2a.3: every change is broadcast.** The store emits `spaces:changed { spaceId, rev }` after each write; `refreshRegistry` in App.tsx listens to it instead of the ad-hoc `terax:space-meta-changed` emits it replaces.

### 2b. The monitor reads the store

- [x] **Task 2b.1: `TabRegistry` is built from the store** plus live session facts (title, cwd, agent status, exit) that Rust already has per PTY. Spaces no window shows are listed. `publishTabs.ts` and the per-window publish path are deleted. (`web_remote/snapshot.rs` rebuilds on every store write and on a coalesced watch of PTY facts; `pty/facts.rs` records OSC 0/2, OSC 7 and the agent transitions. A stored `ptyId` with no live session is listed as no pane, which is how an exited shell reads.)
- [x] **Task 2b.2: tab ids are global, never reused in a process.** Done by block reservation rather than per-tab assignment in the store: `spaces_reserve_ids` gives each window a 4096-wide block once at boot, and the process mints its own ids at `1 << 24` and above (`next_tab_id`). Two windows cannot collide and the persisted id is the tab's id in both places. Layouts saved before ids existed get one at load (`assign_missing_tab_ids`), replaced by the window's own on its next save. The monitor's `tabKey` and `POST /api/tabs` keep accepting `window` for one release, then drop it (learning `l-6ee633e1` explains why it exists).
  - Tests: `snapshot.rs` — a space with no window still lists its tabs; `spaces/mod.rs` — blocks are handed out once each, the process never mints inside one, ids are never reused.
- [x] **Task 2b.3: monitor actions go to the store,** not to "the window that hosts the workspace". Close tab = the store drops the tab and the PTYs are closed (`pty::close_from_view`), so it works with no window at all; the window that showed it, if still alive, only drops it from its screen. New tab = the process mints the id, adds the tab to the space's state and asks the window that shows the space to render it under that id (`newTab`/`newBlockTab`/`newTabInSpace` take the id). A space no live window shows cannot render a new tab, so the request is refused with 404 rather than left as an entry nobody spawns, and a relay-hosted (`/app` page) space is refused for the same reason until Phase 3's view attach.

### 2c. Tab mutations go to Rust first

- [x] **Task 2c.1: mutation commands.** `spaces/mod.rs` + `spaces/ops.rs`: `spaces_apply(space_id, base_rev, op)` with ops open, close, split, close-pane, rename, reorder, activate, move-to-space, plus **resize** (a dragged split's `sizes` had no op in the plan, and without one a resize would be lost the moment 2c.3 removes per-window persistence). Each op either changes the space or returns `{error:"conflict", rev}` / `{error:"refused", reason}`; `spaces_rev(space_id)` answers a fresh version, and `spaces_load` now carries every space's `revs`. Leaves are addressed by depth-first position (a serialized leaf has no id) and an op returns the whole new `state`, so a window has nothing to merge. The document stays the JSON the store already holds, so unknown keys survive an op; a `local: true` tab (dirty buffer, AI diff, git view, private shell) is in memory for the monitor and stripped on write.
  - **Amendment (user-approved 2026-12-03):** `SetLeaf` (a pane's shell id, instance and folder, learned after the tab opened; the monitor and the rescue find panes by it), `Patch` (`path`, `preview`, `kind` editor/markdown, `local`), and `ai-diff` accepted only as `local: true`. Without them nothing could record a new pane's shell once `useSpacePersistence` is gone. `Open` also keeps a free caller id, and a split along the parent's direction adds a sibling as the window does. See the design note.
  - Pure tests per op, a stale `base_rev`, an op that changes nothing when refused, and the local-tab write rule (`ops.rs`).
- [x] **Task 2c.2: `useTabs` becomes a projection.** A window applies `spaces:changed` to its local view; user actions call `spaces_apply` instead of mutating locally. Window-local tabs (dirty editors, AI diffs, private terminals) are flagged in the store and their content stays in the window. Keep the logic in pure TS or Rust and the components thin (the Solid migration decision, `MEMORY.md`).
  - Built as `src/modules/spaces/lib/projection.ts` (pure: `planNextOp`, `projectStoreChange`) and `spaceSync.ts` (the runner). The mutators keep their immediate local step (their callers need ids synchronously); every change goes out as ops in the same tick, one at a time against the last reply's rev, and each reply or other view's write is projected back. Stored tab ids are renumbered at load so windows keep them; handoffs carry ids. Differences from the sketch are listed in the design note.
- [x] **Task 2c.3: delete per-window persistence.** `useSpacePersistence` goes away: the store already holds the layout, so nothing is lost when a window dies.
  - Deleted `useSpacePersistence.ts`, its export and `store.ts` `saveState`; `serializeTabs` became `serializeTabsForStore`. The handoff paths that called `flushNow` now await the sync's `settled()`. `spaces_save_tabs` stays in Rust for one release (older `/app` pages). Replacement tests in `ops.rs` (see the design note).

**Done when:** killing a window process (not closing it) loses no layout; the monitor lists every tab of every space with or without windows; two windows never disagree about a space's tabs.

**Verified in the app (2b, 2026-12-03, Terax Dev on :7690):** the monitor listed 41 spaces / 77 tabs, all named by the shells' own OSC titles and with their live PTY ids, while `publishTabs.ts` no longer exists in the build — so the list could only come from the store. A space pointed at a label no window has (`space-parked`) still listed its tab, and closing that tab from the monitor removed it from the monitor *and* from `terax-spaces.json` with no window involved. New tab on main's `Default` returned a minted id (`16777272`), the window rendered it, and the store then held that id with the spawned PTY (`44`). New tab on the window-less space was refused with 404 (no window can render it — see 2b.3). Not checked: a second desktop window reserving its own id block (there is no way to open one without driving the app's own UI).

**Verified in the app (2c.2, 2026-12-04, Terax Dev on :7690, main window only):** after boot every stored tab of `Default` (130) carried its new shell's `ptyId`/`ptyInstance` in `terax-spaces.json`, written only by `SetLeaf` ops. A monitor New Tab appeared once (no duplicate from the window's own render), the window's `Activate` moved the store's active index to it and its shell id followed; a monitor Close stayed closed. A tab opened in the window with Ctrl+Shift+T kept the window's id (`195`) in the store. Then that window's renderer process was killed 0.5 s after another Ctrl+Shift+T: the file held the new tab, its shell id and the active index. (An earlier try that killed it 0.15 s after the keypress found no new tab; whether the keypress had even been handled could not be told, so the window between an action and its op leaving is unmeasured.) A restart of the process kept 131 tabs (ids renumbered at load, no duplicates). Not checked: two desktop windows at once (a second window needs the app's UI), a browser `/app` page reconnecting, a cross-window move.

**Deletes:** `publishTabs.ts`, `useSpacePersistence.ts`, the window-scoped tab id handling in `tabs.rs`/`RemoteApp.tsx`.

## Phase 3: windows view, nothing hands off

- [x] **Task 3.1: view attach in the hub.** `pty_view(label, ids)` registers the PTYs under the window's stream and starts each from a snapshot plus the tail of its replay log. The hub already does both halves: `rebind` delivers live output to a new label (`rebinding_an_entry_delivers_live_output_to_the_new_label`) and resync restarts from a rebased offset (`a_failed_pty_resyncs_and_delivers_again_from_the_rebased_offset`). The previous view's entry for those PTYs is dropped. The stream token still authenticates the window's stream; it no longer means ownership.
  - The frontend keeps `replayWithoutReplies` (`ptyHandoff.ts` today; move it next to the view attach): a replay must not answer old terminal queries.
  - Hub tests: a second view takes over delivery from the snapshot with no gap and no duplicate; the old view gets nothing more.
  - Done: `pty_view`/`pty_view_drop` (`pty/mod.rs` `view_ptys`, `handoff.rs` `view`, `Attachment::view`, hub `DropView`), classified `Control`. Tests: `attachment.rs` `a_view_takes_the_lease_from_the_previous_view`, `a_terminal_mid_handoff_cannot_be_viewed`; `handoff.rs` `a_new_view_attaches_an_unlisted_pty_from_its_snapshot`, `a_view_that_reloads_reattaches_the_same_ptys`, `a_view_is_all_or_nothing`; `hub.rs` `a_second_view_takes_over_from_the_snapshot_and_the_old_view_gets_nothing`, `a_dropped_view_stops_delivery_until_another_view_takes_it`. No command-level test: the PTY tests are unix-only and need a real `PtyState`.
- [x] **Task 3.2: input and resize from the current view.** Keystrokes go through the session's ordered writer queue (as `write_remote` does). `pty_resize` is accepted from the space's current view; the last view to type or focus sets the size.
  - Done: keystrokes already went through the session's writer queue (`pty_write` → `Session::write`). The view that last called `pty_view` holds the lease, so its writes and resizes are the ones accepted; with one view per terminal (several at once is Phase 4) that is the "latest" rule. `pty_close` from a window is now refused unless that window holds the terminal (`Attachment::closable_by`), so a window that lost a space cannot end its shells while it tidies up; the monitor's close is unchanged. Test: `attachment.rs` `only_the_current_view_may_type_resize_or_close`.
- [x] **Task 3.3: a move is a pointer change.** `spaces_set_view(space_id, label)` updates the store and emits `spaces:changed`. The old window drops that space's tabs from its screen; the new one renders them from the store and calls `pty_view`. If the new window never attaches within the transfer timeout, the store sets `view` back to main. There is no rollback because nothing moved.
  - Done: `spaces_set_view` (store `view`, written with `hostWindowLabel` for one release; `spaces_save_meta` can no longer move a view, so a window's stale list cannot undo a move; `reset_views_of` on a window's Destroyed; a target that never appears falls back to main after 5 s). Windows follow the view in `SpaceSync.follow`: a space that arrives is rendered from the store (`showSpace`), and its panes view their shells because hydration views any leaf whose `ptyInstance` is this run's (`setLivePtyInstance`, `viewPty` in the Ghostty session). A space that leaves is dropped with `releaseTabsForSpace` (views released, `pty_view_drop`, nothing closed; tabs that cannot be shown elsewhere stay in another space here). "Open in new window" and "Bring back" are now `assignSpaceToWindow` (→ `spaces_set_view`) calls. Tests: `mod.rs` `a_set_view_moves_the_space_and_nothing_else`, `a_window_saving_its_space_list_cannot_move_a_view`, `a_view_that_never_attaches_falls_back_to_main`, `the_views_of_a_gone_window_go_back_to_main`; `spaceSync.test.ts` `a_space_that_leaves_the_window_is_dropped_without_closing_its_shells`, `two_windows_read_one_layout`; `assignHost.test.ts` (the store sets the view). Until 3.4 a closing space window still rescues its shells, which can race the new path.
- [x] **Task 3.4: window loss drops the view, nothing else.** `cleanup_webview` on Navigation, WindowDestroyed and relay close only removes the label's streams and views. AppShutdown still kills every shell. The headless revoke policy closes that device's shells explicitly.
  - Done: `cleanup_webview` only resets the stream (navigation) or drops the label's hub entries while keeping them registered (destroy); `AppShutdown` and `close_every_shell` at `RunEvent::Exit` end shells, and closing `main` ends the session as before. A destroyed window's spaces go back to main (`reset_views_of`); a relay's go back when its session retires (`release_relay`), not on the reload that rebuilds it. A headless revoke closes the device's shells (`close_shells_of`). Main no longer runs `pty_close_all` at boot. The rescue and park machinery this made dead went in the same commit (Rust only: `rescue_prepare`, `park_prepare`, `take_parked`, `RescueWaiters`, `remote_rescue_done`, `remote_take_parked`, the `rescues`/`parked` state, `spares_destroyed_window`, the `spaces:host-changed` emit). Tests: `pty/mod.rs` `destroying_a_webview_only_drops_its_views`, `a_revoked_device_s_shells_are_closed_explicitly`; `sessions.rs` `a_retired_relay_only_drops_its_views`, `a_reloaded_page_keeps_its_label_and_hands_nothing_over`, `a_headless_revoke_closes_the_set`, `a_headless_revoke_on_the_command_path_closes_the_set`; the closed space window's spaces going to main is `spaces/mod.rs` `the_views_of_a_gone_window_go_back_to_main`.
- [x] **Task 3.5: browser `/app` boots by viewing.** The page reads its spaces from the store and calls `pty_view`; `planRemoteSpaces`' reclaim and `returnTo` logic go away. A reload is a new view of the same spaces.
  - Done: boot restores exactly the spaces whose view names this window (`restoreHostedTabs`), and panes whose shells still run view them; no window claims a space by its label any more, and the parked take is gone (`parked.ts` deleted). `planRemoteSpaces` lost `returnTo` and its reclaim: a page with no space shows main's on a headless host (`take`) or makes its own. Leaving for the Monitor sets the page's views to main. The store now sends every view back to main when it loads, since at a cold start no other window exists; the frontend's orphan reclaim, which a saved list can no longer do since 3.3, is gone with it. Tests: `useSpacesBoot.test.ts` `a_reloaded_page_views_the_spaces_it_had`, `a_space_is_rendered_once_from_the_store`, `a_late_window_boots_from_the_store`; `remoteSpaces.test.ts` `a_reloaded_page_takes_nothing_back_by_itself`; `spaces/mod.rs` `a_cold_start_shows_every_space_in_main`.
- [ ] **Task 3.6: delete the handoff machinery.**
  - Rust: the handoff phases in `pty/handoff.rs` and `attachment.rs` (Preparing/Detached/Attaching, rollback, park), `parked`/`rescues` in `PtyState`, `rescue_prepare`, `spares_destroyed_window`, `RescueWaiters`/`rescue_relay`/`park_relay`/`discard_parked` in `sessions.rs`, `remote_rescue_done`, the `spaces:host-changed` emit in `lib.rs`.
  - Frontend: `ptyHandoff.ts` (except `replayWithoutReplies`), `moveTabsAcrossWindows.ts`, `rescue.ts`, `windowReady.ts`, `handoffSession.ts`, `attachWaiter.ts`, the reclaim/rescue/tabs-moved/tabs-attached listeners in App.tsx, `SpaceMeta.returnTo`, `hostWindowLabel` (migrated to `view`).
  - Tests for deleted code go with it; every behaviour they guarded must have a replacement test in 3.1–3.5.
- [ ] **Task 3.7: docs and learnings.** Rewrite `docs/remote-serve.md` "What happens to /app's terminals when the page goes away" to one paragraph; save a learning that replaces the rescue/park ones (`trail note --replaces`).

**Done when:** moving a space between main, a space window and a browser, in any order and at any speed, never shows "Could not bring … back", never loses output, and closing either side mid-move leaves the space visible in main with its shells running.

## Phase 4 (optional): one space in several windows at once

Only if wanted after Phase 3.

- [ ] Credit per (view, PTY) in the hub; a view that falls behind is rebuilt from a snapshot, as `stream.rs` does past `LAG_BYTES`.
- [ ] `view` becomes a set; input from any view; size follows the latest active view.

## Risks and how each phase contains them

- **Upstream merges.** Phases 2c and 3 rewrite large parts of `src/app/App.tsx` (3,500 lines) while upstream migrates to Solid. Moving behaviour into Rust and pure TS shrinks what each merge has to touch afterwards. Merge upstream before starting 2c and again before 3.
- **The settings file.** Phase 2a keeps today's keys, so a downgrade still reads it. `view` replaces `hostWindowLabel` only in Phase 3, with a read-both migration for one release.
- **Windows coverage.** The PTY tests are `#[cfg(all(test, unix))]`. New lifetime rules need command-level tests that also run on Windows (learning `l-030c99cf` on how the commit bug survived).
- **Backpressure.** A desktop view keeps the credit stream (`hub.rs`); a browser view keeps the replay-log path. Phase 3 changes who is registered, not how bytes flow.
- **Scope creep.** Window-local tabs stay window-local. No CRDT for editors.

## Order

Phase 0 → 1 → 2a → 2b → 2c → 3 → (4). Phases 0, 1, 2a and 2b each fix something users see on their own (no lost shells, no lost layout, a complete monitor). 2c and 3 are the refactor that removes the handoff machinery, and each needs its own design review before code.
