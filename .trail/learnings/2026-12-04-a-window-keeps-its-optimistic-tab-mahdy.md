---
title: "A window keeps its optimistic tab edit and sends the difference to the spaces store, one op at a time"
author: Mahdy
date: 2026-12-04
branch: dydev
id: l-5e8a015b
scope: repo
status: active
src: agent
touches:
  - src-tauri/src/modules/spaces/mod.rs
  - src-tauri/src/modules/spaces/ops.rs
  - src/modules/spaces/lib/projection.ts
  - src/modules/spaces/lib/spaceSync.ts
  - src/modules/spaces/lib/serialize.ts
  - src/modules/tabs/lib/useTabs.ts
---

## Decided
- `useTabs`' mutators still change the window's tabs at once; `spaceSync.ts` asks `planNextOp` (pure, `projection.ts`) for the next `spaces_apply` op that makes the store's copy match, sends it against the last reply's rev, and repeats until there is none. About 25 callers need a new tab's id (and an agent's leaf ids) synchronously, so making every mutator await the process was not worth it.
- Replies and other views' writes are applied with `projectStoreChange`, which applies only what the *store* changed between two states. A reply to the window's own op is then a no-op, and an edit not sent yet is never undone.
- `Open` keeps the caller's id when free; the store renumbers every stored tab id at load (above every window's block), so a window that hydrates a layout keeps the stored ids. Handoffs carry ids.
- A hosted space the window shows no tab of is left alone (it is between windows), and tabs detached for a handoff are marked departed so the source never closes them in the store.

## Tried and ruled out
- Matching a split or a closed pane by tree shape alone: two panes of one row split or closed the same way give the same shape. The planner tries the focused pane first for a split and matches PTY ids for a close.
- Projecting the whole stored state onto the window (not just the change): it would revert edits still waiting to be sent and remount terminals.

## Watch out
- The planner must converge: anything compared in `tabOp` has to be something an op can set, or it closes and reopens the tab (same id). Sizes compare with "absent = even", custom titles trimmed.
- `spaces:changed` comes only after the 300 ms disk write, with the rev at write time; a window compares revs, never content, to skip its own writes.
- `save_meta` bumps every space's rev, so a conflict after a meta save is normal: the window reloads and plans again.
- `trail note` in this session appended to an unrelated existing learning instead of creating one; this file was written by hand.

In the code: `src/modules/spaces/lib/projection.ts` (`planNextOp`, `projectStoreChange`), `src/modules/spaces/lib/spaceSync.ts` (`SpaceSync`), `src-tauri/src/modules/spaces/mod.rs` (`renumber_tab_ids`).
