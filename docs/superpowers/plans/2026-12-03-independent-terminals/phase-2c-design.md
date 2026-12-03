# Phase 2c design: tab mutations go to Rust first

Status: proposed, waiting for review. Nothing here is implemented.

Phase 2b made the process the only *reader* of a space's layout: the monitor
lists every space from `terax-spaces.json` and the live PTYs. Windows still
*write* their own layout, so two windows can disagree for one debounce window,
and a window that dies mid-edit takes the edit with it. Phase 2c moves the write
side in: a tab change is a command, and a window renders the result.

## Types

`src-tauri/src/modules/spaces/ops.rs`, mirroring `SerializedTab`
(`src/modules/spaces/lib/serialize.ts`) so the file keeps its shape:

```rust
/// One change a view asks for. Tab and leaf ids are the caller's, as today.
pub enum TabOp {
    Open   { tab: NewTab },            // kind, cwd, shell, blocks, kind-specific fields
    Close  { tab_id: u32 },
    Split  { tab_id: u32, leaf_id: u32, dir: SplitDir },
    ClosePane { tab_id: u32, leaf_id: u32 },
    Rename { tab_id: u32, title: Option<String> },
    Reorder { tab_id: u32, index: usize },
    Activate { tab_id: u32, leaf_id: Option<u32> },
    MoveToSpace { tab_id: u32, to_space: String, index: usize },
}

pub struct Applied { pub rev: u64, pub tab_id: Option<u32> }
pub struct Conflict { pub rev: u64 }   // the caller's base_rev was stale
```

Ids: the process mints tab ids (`next_tab_id`, Phase 2b) and returns them in
`Applied`. Leaf ids stay window-local — nothing outside a pane tree refers to
them, so `useTabs` keeps `allocId` for leaves only. `spaces_reserve_ids` then
covers leaf ids and nothing else; it is not deleted, it is narrowed.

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
