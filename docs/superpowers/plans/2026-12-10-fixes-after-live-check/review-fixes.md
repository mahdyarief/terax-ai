# Review of the first pass, and what to fix

Reviewed 2026-12-10 against the working tree (nothing committed yet). The
plan's A, B and C are mostly in. Checks rerun by the reviewer:

| Check | Result |
|---|---|
| `cargo test -p terax-pty-core -- shell_init` | 15 passed, 0 failed |
| `cargo test -p terax --lib -- modules::pty:: web_remote::app::policy` | 139 passed, 0 failed |
| `cargo clippy --workspace --lib --tests -- -D warnings` | exit 0 |
| `vitest run src/modules/terminal src/settings src/web` | 163 files, 3259 passed, 52 skipped |
| `tsc --noEmit` | exit 0 |
| `pnpm lint` | 0 errors, 147 warnings (same as before) |
| biome on the five web-remote files | clean |
| leftover `terax-host-*` units or `terax-agent` processes after the tests | none |

B (shell list) and C (web remote) are accepted. A needs the three fixes
below. Do them in order, then rerun the checks in `plan.md` and report.

## 1. The legacy raw-id branch does not work, and is not needed: remove it

`view_ptys` (`src-tauri/src/modules/pty/mod.rs:930-956`) remaps a legacy id
to `resolved_app_id(id)` and returns the replay under the new id. The
frontend ignores that: `useGhosttyTerminalSession.ts:1134` calls
`viewPty(session.viewPtyId)` and keeps using `viewPtyId` (the old number)
for `pty_write` and `pty_resize`. Those would hit `unknown id` again, or the
in-process terminal that owns that number.

Round 2 was never released, and no hosted shell from it is alive (the host
that held them exited idle). So drop the branch instead of teaching the
frontend to adopt a new id:

- Delete `resolved_app_id` and the `ids` remap in `view_ptys`; keep
  `view_ptys` binding exactly the ids it was given.
- In `view_ptys`, call `hosted::attach` only for missing ids that are in the
  hosted range (`hosted::wire_id(id).is_some()`). A missing id below the
  base is simply missing: the existing "no terminal {id}" error makes
  `viewPty` return null and the pane starts a new shell, which is right.
- `hosted::attach(state, label, id)`: `let wire = wire_id(id).ok_or(...)?`;
  no fallback to `PtyId::from(id)`. Remove the `shortcut:` comment that
  belonged to the legacy branch.
- Update the plan's A section in one line: legacy ids are not carried over
  (unreleased; frontend keeps its id).

## 2. The legacy test asserts nothing: replace it

`a_saved_leaf_with_a_legacy_raw_host_id_attaches_to_the_host`
(`src-tauri/src/modules/pty/remote.rs`, after line 849) asserts
`!ptr_eq(..) || app_id != 1`, which is always true because `app_id` is
never 1, and it never calls `attach` or `view_ptys`. Delete it. Add instead,
beside it:

- `attach_never_binds_an_in_process_id`: with an in-process session at id 1
  in `state`, `hosted::attach(&state, "main", 1)` returns `Err` and the
  session under 1 is still the in-process one (`Arc::ptr_eq`).
- `attach_of_an_attached_hosted_id_is_a_no_op`: insert a hosted session at
  `app_id(wire)`, call `attach` with that app id, it returns `Ok` and the
  registry still holds the same `Arc`.

If `attach` needs `APP`/`config()` before it can return, order the checks so
the range check and the "already attached" check come first; do not add a
test-only path.

## 3. A refused insert still removes the live session when it ends

The original mechanism is still there. When `insert_new` refuses an id
(`hosted.rs` `open` and `attach`, `mod.rs` `pty_open`), the newcomer is
dropped; when its shell ends, its waiter calls `PtyEvents::reaped(id)`
(`terax-pty-core/src/session.rs:871`), and `AppEvents::reaped`
(`mod.rs:432`) does `state.take(id)`, which removes **the occupant** that
`insert_new` meant to keep. With hosted ids in their own range this needs
two hosted sessions with one id, so it is rare, but `insert_new`'s promise
is false until this is fixed.

- In `AppEvents::reaped` (and the test `StateEvents::reaped`,
  `mod.rs:1155`), take the session only if the one registered under that id
  has finished (`session.finished` is set to true right before `reaped` is
  called, `session.rs:867`). Add a `PtyState::take_finished(id)` for it; do
  not change the `PtyEvents` trait.
- `pty_open` (`mod.rs:602-605`): on a refused insert the in-process shell is
  already running and is now tracked by nothing. End it before returning the
  error (`session.end()` then `session::drop_session`), the way the existing
  "finished before insert" branch below it disposes of a session. `insert_new`
  must give the session back on refusal for that (`Err((message, session))`
  or similar); `hosted::open` then closes the host pty as it does now.
- Test in `mod.rs` tests: `insert_new` refuses a second session at id 1, the
  second session's shell exits (`end()`), wait for its reap, and the first
  session is still registered under id 1.

## Not to change

- `HostBridge.tsx` import order: biome's organizeImports wanted it, and the
  file is now clean.
- The scenario test `a_hosted_terminal_never_takes_an_in_process_terminals_id`
  inserts directly instead of going through `hosted::open` (which needs an
  `AppHandle`). Acceptable.

## Then

Rerun the plan's "Checks" (all eight, `umask 022`, limits as in
`agent-prompt.md`), and report each with its exit code and counts. Rebuild
the release binary at the end and give its size. Do not commit until the
user asks.
