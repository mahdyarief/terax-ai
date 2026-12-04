# Phase 2c design: tab mutations go to Rust first

Status: 2c.1 is implemented (`spaces/mod.rs` + `spaces/ops.rs`, commit
`feat(spaces): tab mutations the process applies, with one version per
space`), with the amendment below (`SetLeaf`, `Patch`, local `ai-diff`).
2c.2 is implemented (`projection.ts`, `spaceSync.ts`; see "How 2c.2 was
built"), and 2c.3 deleted `useSpacePersistence` (see the note under
"Replacement tests"). The section below says what was
built and where it differs from the sketch this note started as.

Phase 2b made the process the only *reader* of a space's layout: the monitor
lists every space from `terax-spaces.json` and the live PTYs. Windows still
*write* their own layout, so two windows can disagree for one debounce window,
and a window that dies mid-edit takes the edit with it. Phase 2c moves the write
side in: a tab change is a command, and a window renders the result.

## Types

`src-tauri/src/modules/spaces/ops.rs`, mirroring `SerializedTab`
(`src/modules/spaces/lib/serialize.ts`) so the file keeps its shape:

```rust
#[serde(tag = "op", rename_all = "camelCase")]
pub enum TabOp {
    Open { tab: Value, activate: Option<bool> },   // a SerializedTab; its id is ignored
    Close { tab_id: u32 },
    Split { tab_id: u32, leaf: usize, dir: String },
    ClosePane { tab_id: u32, leaf: usize },
    Rename { tab_id: u32, title: Option<String> },
    Reorder { tab_id: u32, index: usize },
    Activate { tab_id: u32, leaf: Option<usize> },
    MoveToSpace { tab_id: u32, to_space: String, index: Option<usize> },
    Resize { tab_id: u32, path: Vec<usize>, sizes: Vec<Value> },  // added; see below
    SetLeaf { tab_id: u32, leaf: usize, pty_id: Option<u32>,      // amendment
              pty_instance: Option<String>, cwd: Option<String> },
    Patch { tab_id: u32, fields: Map<String, Value> },            // amendment
}

pub struct Applied {
    pub rev: u64,                  // the space's version after the write
    pub tab_id: Option<u32>,       // the id minted for Open
    pub active_tab_index: u64,
    pub state: Value,              // the whole state:<space>, ready to hydrate
    pub touched: Vec<String>,      // a move writes two spaces; not on the wire
}

pub enum ApplyError {
    Conflict { rev: u64 },         // the caller's base_rev is stale
    Refused { reason: String },    // the op does not describe this space
}
```

Two corrections to the sketch, both from building it:

- **Leaves are addressed by depth-first position, not by id.** A serialized
  leaf carries no id — the window allocates ids when it hydrates — so
  `leaf: 2` names the third pane of the tab. Adding leaf ids to the file would
  have been an on-disk change for no gain: the positions move only when the
  store itself splits or closes a pane, and both happen inside the same lock.
- **`Resize` exists.** The plan's op list has no way to record a dragged split.
  Once 2c.3 deletes `useSpacePersistence`, a window that only resizes locally
  would lose the drag on reload, so `Resize { path, sizes }` (path = child
  indices from the tab's root) is part of 2c.1 rather than a later addition.

### Amendment (user-approved 2026-12-03)

Checking 2c.2 against the code showed that the first op set could not replace
`useSpacePersistence`: that hook was the only writer of facts a window learns
*after* a tab opens, and two of them other parts of the app depend on.

- **`SetLeaf { tab_id, leaf, pty_id?, pty_instance?, cwd? }`.** A shell starts
  when its pane mounts, after `Open`. The monitor finds a pane's live shell
  only through the leaf's stored `ptyId` (`web_remote/snapshot.rs`), and
  `planRescue` matches frozen shells by it; the folder after a `cd` is what a
  restore reopens. Absent fields are left as they are; naming none is refused.
- **`Patch { tab_id, fields }`**, limited to `path` (a renamed file),
  `preview` (a pinned preview tab), `kind` between `editor` and `markdown`
  (a markdown view that opens its source) and `local` (an editor that became
  dirty or clean). Any other key, or a value of the wrong type, refuses the
  whole patch. Close + Open could express some of these, but it changes the
  tab's id, and the monitor names tabs by id.
- **`ai-diff` is a known kind only with `local: true`**: its proposed content
  exists only in the window, so it can be listed but never restored, and a
  patch to `local: false` is refused.

Two smaller changes came out of the same check:

- **`Open` keeps the caller's id when no tab holds it.** A window renders a
  new tab under an id from its own reserved block (2b.2) the moment the user
  asks for it, and some 25 callers use that id synchronously (agent launches,
  file opens). An id another tab already holds is still minted fresh, and the
  id used is returned either way.
- **A split along the parent's own direction adds a sibling**, as the window's
  `splitLeaf` does, instead of nesting a new split. Otherwise the store's tree
  and the window's would differ in shape after the second split.

Ids: the process mints tab ids (`next_tab_id`, Phase 2b) and returns them in
`Applied`. Leaf ids stay window-local, so `useTabs` keeps `allocId` for leaves
only; `spaces_reserve_ids` is narrowed to them in 2c.2.

Versions are per space and never persisted: `spaces_load` returns `revs`, every
mutation bumps its space (a move bumps both), and `spaces:changed` reports the
bumped number. A refused op bumps nothing, and `base_rev: null` means "whatever
is there" for a caller that has just loaded the space.

Window-local tabs carry `local: true` in the store: in memory so the monitor
lists them, stripped by `Document::write_atomic` so the file keeps today's
shape (a restart still does not reopen a stale diff or a dirty buffer).

### How 2c.2 was built (and where it differs from the sketch)

- **The window keeps its optimistic step.** `useTabs`' mutators still change
  the window's tabs at once: about 25 callers need the new tab's id (and an
  agent's leaf ids) synchronously. `spaceSync.ts` then sends the difference:
  `planNextOp` (`projection.ts`, pure) compares the space as the window shows
  it with the store's last answer and returns one op; each reply becomes the
  base for the next plan, so the planner never predicts the store's result.
  Every change of one tick is sent within that tick, with no debounce.
- **The window draws from the store's answer.** Each reply's `state`, and any
  other view's write (`spaces:changed` with a newer rev → `spaces_load`), goes
  through `projectStoreChange`: it applies only what the *store* changed
  between the two states (tabs added are hydrated cold under the store's id,
  tabs removed leave the window, trees and titles are reconciled leaf by
  depth-first position, so a pane keeps its terminal). A reply to the window's
  own op changes nothing on screen, and an edit not sent yet is never undone.
- **Ids.** The process does not mint ids for tabs a window opens: `Open`
  keeps the caller's (see the amendment), so `spaces_reserve_ids` stays as it
  is. The store gives every stored tab a fresh id at load (`renumber_tab_ids`,
  above every window's block), so a window that hydrates a layout keeps the
  stored ids and the monitor's ids stay the window's ids across reloads.
  Handoffs carry ids for the same reason.
- **Conflict.** The caller reloads, applies the other view's change, and plans
  again from the fresh state. What goes out then is not the stale op but the
  difference between the window and the new state: if the other write removed
  what the op was about, nothing is sent.
- **No `origin` on `spaces:changed`.** A reply's rev is at least the event's,
  so a window already knows its own writes by rev.
- **Moves between windows during 2c.** The source marks the tabs it detaches
  as departed, so it never closes them in the store. The receiving window
  shows them under the same ids, and its planner sends `MoveToSpace` from the
  space the store holds them in; if the store no longer holds them, the
  handoff's tab list is opened instead, under the same id. A space the window
  shows no tab of is between windows and is left alone.
- **Window-local tabs** are serialized with `local: true`: private terminals
  (with no PTY ids, so the monitor cannot attach), dirty editors, AI diffs and
  git views. A reloaded window never hydrates one; its planner closes them.

## Commands

```rust
#[tauri::command] spaces_apply(space_id: String, base_rev: u64, op: TabOp)
    -> Result<Applied, Conflict>;
#[tauri::command] spaces_rev(space_id: String) -> u64;
```

`spaces_apply` runs under the store's document lock, so check-base-rev-and-write
is one step; two windows cannot interleave. The tab tree is validated before it
is written (unknown tab or leaf → no change and an error), and the write is
announced like any other store write. `spaces_rev` exists for a window that
boots mid-session and needs a `base_rev` without a full load.

`spaces_save_tabs` stays for one release: a browser page from an older build
still calls it, and it is how the current `/app` persists. It stops being called
by this build.

## Events

`spaces:changed { spaceId, rev }` (already emitted) becomes the only way a
window learns a layout changed, including its own change. Add `origin: Option<String>`
so a window can tell its own echo apart when it wants to keep scroll or cursor
state; it must not use it to skip applying the change.

A rejected command returns `Conflict` with the current rev; the caller reloads
that space and does not retry automatically — the action was the user's, and
the next one will use the fresh rev.

## What gets deleted

- `src/modules/spaces/lib/useSpacePersistence.ts` and its calls in `App.tsx`.
- `serializeTabs`' persistence path as a *writer*: `serialize.ts` keeps the
  types and `hydrateTabs` (used by boot restore), but nothing serializes a
  window's live tabs to disk any more. Handoff serialization stays until
  Phase 3.
- The local mutators in `useTabs.ts` (`newTab`, `newBlockTab`, `newTabInSpace`,
  `closeTab`'s tree edit, `splitActivePane`, `closePane`, `renameTab`,
  `reorderTab*`, `setActiveId`'s persistence half, `moveTabToSpace`) become
  thin calls to `spaces_apply` plus a projection step.
- Window-local tab kinds (dirty editors, AI diffs, private terminals) keep
  their content in the window and are flagged `local: true` in the store so the
  monitor lists them without pretending to show their contents.

## Replacement tests

One row per deleted behaviour; each row names the test that replaces it.

| Deleted behaviour | Test now | Replacement |
|---|---|---|
| A tab change reaches disk after a 3 s (1 s in a browser) debounce | none direct; covered by `useSpacesBoot.test.ts` | `ops.rs`: `a_mutation_is_on_disk_when_the_command_returns` (store reads back the new tab without waiting) |
| A page that goes away mid-debounce keeps its last layout | `App.tsx` `flushNow` on `pagehide` | `ops.rs`: `a_window_that_never_flushes_loses_nothing` — apply, drop the caller, read the store |
| Two windows don't overwrite each other's space | by construction (one file, one writer) | `ops.rs`: `a_stale_base_rev_is_refused_and_changes_nothing` |
| A deleted space's state goes away | `spaces/lib/store.test.ts` (`deleteSpaceData`) | unchanged, plus `ops.rs`: `a_mutation_on_a_deleted_space_is_refused` |
| `useTabs` keeps the active tab valid after a close | `planCloseTabs*`, `nextActiveInSpace`, `applyCloseTabsPlan` | same pure tests, fed by `spaces_apply(Close)`'s result: `projection.test.ts` `a_close_applies_the_stores_active_tab` |
| Split and close-pane trees persist | `splitView.test.ts` (pure) | `ops.rs`: `a_split_then_close_pane_round_trips_the_tree` |
| A tab's id is stable across a reload | `serialize.test.ts` (2b) | `ops.rs`: `a_tab_keeps_its_id_when_the_window_reloads` |
| Move to another space | `useTabs.transfer.test.ts` | `ops.rs`: `moving_a_tab_leaves_both_spaces_written`, plus the existing pure test for the follow-active rule |

As built (2c.3): `a_mutation_is_on_disk_when_the_command_returns`,
`a_window_that_never_flushes_loses_nothing` (also as a runner test in
`spaceSync.test.ts`) and `a_mutation_on_a_deleted_space_is_refused` are new in
`ops.rs`. The other rows were already covered by 2c.1's tests under other
names, so they were not duplicated: `a_stale_base_rev_is_a_conflict_not_a_write`
(stale base), `a_split_adds_a_pane_and_closing_it_collapses_again` (split and
close-pane round trip), `a_move_writes_both_spaces` (move), and
`an_open_keeps_a_free_caller_id_and_mints_over_a_clash` with `mod.rs`
`every_stored_tab_gets_a_process_id_at_load` (ids across a reload; the
2b-era `serialize.test.ts` test now checks that hydration keeps the id).
`serializeTabs` became `serializeTabsForStore`, which the runner uses and the
serializer tests exercise; nothing writes a whole layout any more.

## Risks

- `App.tsx` is 3,500 lines and upstream is migrating to Solid. Keep the
  projection in one pure module (`projection.ts`, tested) and the JSX diff to
  calls into it.
- A window that is offline (a relay page whose socket dropped) must not keep a
  `base_rev` it can never satisfy: on reconnect it calls `spaces_rev` and
  reloads the space it was showing.
- Handoffs still ship tabs in events until Phase 3. During 2c a moved tab is
  written by the receiving window through `spaces_apply(MoveToSpace)` after the
  handoff commits; the handoff's own tab list is the fallback when that fails,
  and Phase 3 deletes both.
