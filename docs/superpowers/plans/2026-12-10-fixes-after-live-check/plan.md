# Fixes from the first live check of background terminals

**Status (2026-12-10):** planned, not started. Found while the user tried
`terminal.host` on the installed `0.9.9-dy` build (headless,
`terax-remote.service`, browser on `/app`).

Three things are wrong, plus one unfinished plan:

| | What the user saw | Severity |
|---|---|---|
| A | A new terminal opens blank; typing does nothing | bug, loses shells |
| B | The shell picker lists `bash` twice | small bug, also upstream |
| C | Work for `2026-12-10-web-remote-host-status` is in the tree but lint fails and some checks were not run | unfinished |

Do them in the order A, B, C. One commit per letter.

---

## A. A host's terminal id can collide with a live in-process terminal

### Evidence (journal of `terax-remote`, 2026-12-10)

```
15:13:22 pty opened id=1 / id=2 / id=3          (in-process, setting off)
22:58:01 host started (setting turned on)        then exits idle after 600 s
23:15:40 host started again (new instance)
23:15:41 pty opened in the host id=1
23:15:56 WARN pty_resize: unknown id=1
23:15:59 WARN pty_write: unknown id=1
23:16:13 pty opened in the host id=2 ... unknown id=2
23:16:19 pty opened in the host id=3 ... unknown id=3
23:17:19 pty opened in the host id=4  -> works (local id 4 had closed at 22:51)
```

### Cause

- The host mints ids from 1 for every new host instance
  (`terax-agent host`). The app's in-process terminals also start at 1
  (`PtyState.next_id`).
- `hosted::open` (`src-tauri/src/modules/pty/hosted.rs:264-330`) uses the
  host's id as the app's session key and does
  `sessions.write().insert(id, session)` (line 318). If an in-process
  terminal already has that id, the insert **replaces** it.
- The replaced in-process session is dropped; its waiter then reports
  `reaped(id)` (`AppEvents::reaped`, `src-tauri/src/modules/pty/mod.rs:419`),
  which calls `state.take(id)` and removes the **new hosted** session. The
  hosted pane now gets `unknown id`, and the old in-process tab lost its
  session too (its bash keeps running, unreachable, until Terax quits).
- `hosted::attach` (`hosted.rs:336-339`) returns `Ok(())` early when
  `sessions.contains_key(&id)`. With colliding ids that can bind a saved
  hosted leaf to an **in-process** shell that happens to have the same number.
- `next_id.fetch_max(id + 1)` (lines 319, 367) only stops an in-process
  terminal from taking a host id *after* the host minted it; it does not
  help when local ids came first, and a host restart begins at 1 again.

It is reachable whenever the setting is turned on while in-process terminals
are open, and after every idle host exit (`--idle-exit 600`) while any
in-process terminal with a low id is alive.

### Decision: host ids get their own range in the app

- App session id for a hosted terminal = `HOST_ID_BASE + wire_id`, with
  `HOST_ID_BASE = 1 << 30` (`RESUME_FLAG >> 1`). In-process ids stay below it, and every hosted id stays below the ack wire's `RESUME_FLAG` (bit 31). A wire id that does
  not fit (`wire_id >= 1 << 30`) is an error, as `narrow` already does for
  `u32`.
- Two small functions in `hosted.rs` replace `narrow`: `app_id(wire) ->
  Result<u32, String>` and `wire_id(app_id) -> Option<PtyId>` (None below the
  base). Every place that turns one into the other goes through them:
  - `open`: key and `PtyOpenResult.id` use `app_id(wire)`; `grant`, `remote::
    parts` and anything talking to the host keep `wire`.
  - `attach(state, label, id)`: today callers pass `u64::from(app id)` as the
    wire (`mod.rs:920`). Change the parameter to the app id and derive the
    wire inside. Legacy ids are not carried over (the round-2 work was never
    released, and the frontend keeps the id it saved): a saved leaf below the
    base is simply missing, the pane starts a new shell, and no hosted shell
    from round 2 is alive. A missing id in the hosted range is joined from
    the host's replay log.
  - `host_detached` (`hosted.rs:461-474`): compares `u64::from(*id) ==
    shell.id`; compare `wire_id(*id) == Some(shell.id)` instead, and return
    the app id in `Detached.id` if the frontend uses it to attach (check
    `src/settings/sections/GeneralSection.tsx` and `host.ts`).
  - `stop_all`, `list`: talk wire ids to the host; unchanged.
  - Remove `next_id.fetch_max(id + 1)` from `open` and `attach`: with the
    base it would push in-process ids above 2^30.
- No silent overwrite anywhere: add `PtyState::insert_new(id, session) ->
  Result<(), String>` that refuses an occupied id (logs a warning) and use it
  in all three registry inserts (`hosted.rs:318`, `hosted.rs:366`,
  `mod.rs:589`). In `hosted::open`, a refused insert closes the host's pty
  (`workspace.pty_close(wire)`) and returns `Err`, so the caller falls back to
  an in-process terminal (`mod.rs:510-512`). `attach`'s early return checks
  that the session under that key `is_hosted()`.

Rejected:
- Close the colliding host pty and ask for another until one is free: spawns
  and kills a shell per collision (16 live local terminals = 16 throwaway
  bash processes running rc files).
- A "first id" field in the protocol's `PtySpec`: a protocol v5 change and a
  host-side change for something the app can fix alone.
- Restarting Terax after turning the setting on: hides the bug; an idle host
  exit brings it back.

### Watch out

- Grep for places that assume a pty id is small or signed: `as i32`,
  `i32`, `u16`, JSON schemas, the binary stream framing in `web_remote`
  (`pty_stream_open`), the monitor (`src/web/`) and `terax-spaces.json`
  readers. 2^30 + n must survive every one of them; JS numbers are fine. (First pass used 2^31: the ack wire reserves bit 31 as `RESUME_FLAG`, so every hosted pane failed with "pty id out of range" in the live check.)
- `terax-spaces.json` keeps the same field and meaning (the app's id for the
  pane's terminal); only the values of new hosted leaves change. No schema
  change. If you find a reader that would break, stop and report it instead
  of changing the format.
- Learning "Terminals outlive every window" (`.trail/learnings/
  2026-12-04-terminals-outlive-every-window-only-quit-mahdy.md`) still holds:
  nothing here closes a terminal that is not already a failed open.

### Tests (Unix only, beside the existing `hosted.rs` tests)

1. `app_id`/`wire_id` round-trip; `wire_id` of an in-process id is `None`;
   a wire id `>= 1 << 30` is an error; the largest hosted id is below `RESUME_FLAG`.
2. `insert_new` refuses an occupied id and leaves the first session in place.
3. The scenario itself, with the real-host helpers the hosted tests in
   `src-tauri/src/modules/pty/remote.rs` already use (`hosted()`,
   `open_in_host`, `attach`; see
   `closing_mains_window_detaches_a_hosted_shell_instead_of_ending_it` at
   line 777, which also inserts with a raw `u32::try_from(id)` and must move
   to the app id): open an in-process terminal (id 1), enable the host, open a
   hosted terminal; both ids answer `pty_write`; the in-process one is still
   in `sessions` after its neighbour opened; the hosted id is `>= 1 << 30`.
4. `hosted::attach` refuses an id below the hosted range and leaves the
   in-process session under it untouched; attaching an id that is already
   attached is a no-op (replaces the legacy-id test, see `review-fixes.md`).

---

## B. The shell picker lists the same shell twice

### Cause

`list_shells` on Unix (`src-tauri/crates/terax-pty-core/src/shell_init.rs:
341-369`) dedups by the path string. On a merged-`/usr` system `/bin` is a
symlink to `usr/bin`, and `/etc/shells` lists both `/bin/bash` and
`/usr/bin/bash` (also `sh` and `rbash`), so `bash` appears twice. Upstream
has the same code (`src-tauri/src/modules/pty/shell_init.rs:338` on
`crynta/terax-ai` `main`).

### Decision

Dedup on the **canonical directory plus the file name**:
`fs::canonicalize(parent)` joined with the file name, falling back to the
path itself when the directory does not resolve. Keep the first path seen
(the login shell is first, so its spelling wins).

Rejected: `fs::canonicalize(path)` of the whole path. `rbash` is a symlink
to `bash` but behaves differently (restricted shell, chosen by `argv[0]`);
resolving the file would drop `rbash` as a duplicate of `bash`.

### Tests

Unit test in `shell_init.rs` with a temp dir: `real/bash` (a file),
`link -> real` (a dir symlink), `real/rbash -> bash`; candidates
`link/bash`, `real/bash`, `real/rbash` give two entries, `bash` (first
spelling) and `rbash`. Factor the dedup into a small function that takes the
candidate list so the test does not read `/etc/shells`.

Worth offering upstream later as a separate PR; not part of this task.

---

## C. Finish `2026-12-10-web-remote-host-status`

The diff matches its plan (policy, `HostBridge`, `hostRowText`), and these
pass: `cargo test -p terax --lib -- web_remote::app::policy` (9 passed),
`vitest run src/modules/terminal/lib src/settings` (324 passed), `tsc
--noEmit` (exit 0). Still wrong or not run:

- Biome, in the files this work added or changed (all fixable, and these are
  the agent's own lines, so fixing them is allowed):
  - `src/modules/terminal/lib/HostBridge.tsx:1` organizeImports (the new
    `isRemoteRuntime` import; `HEAD` was clean).
  - `src/modules/terminal/lib/HostBridge.test.tsx:13,30`
    `noConfusingVoidType`, and its formatting.
  - `src/modules/terminal/lib/host.test.ts:2` organizeImports, and its
    formatting.
  Fix by hand or with `pnpm exec biome check --write <that one file>` **only
  on the two new test files**, which are wholly new; for `HostBridge.tsx`
  move the one import by hand. Never run biome `--write` on any other file.
- Not run yet: `cargo test -p terax --lib -- modules::pty::hosted`, clippy,
  `pnpm lint`. Run them (after A and B, once).
- The release build at 23:18 may predate the last edit; rebuild at the end.
- Files from the build have mode `600`/`700`: the build ran without
  `umask 022`. Use `umask 022` for builds and tests.

---

## Checks (after A, B, C)

1. `cargo test -j 2 --locked -p terax-pty-core -- shell_init`
2. `cargo test -j 2 --locked -p terax --lib -- modules::pty::`
3. `cargo test -j 2 --locked -p terax --lib -- web_remote::app::policy`
4. `cargo clippy -j 2 --locked --workspace --lib --tests -- -D warnings`
5. `scripts/host/survives-a-unit-stop.sh` (must still PASS, no leftover
   units or processes)
6. `pnpm exec vitest run src/modules/terminal src/settings src/web`
7. `npx tsc --noEmit`; `pnpm lint` (no errors on changed lines)
8. `pnpm build`, then `pnpm tauri build --no-bundle`; `terax` ≤ 21,122,192
   bytes

## Live check (the user, after install and a `terax-remote` restart)

1. With the setting **off**, open three terminals. Turn the setting on, open
   a new terminal: it shows a prompt and takes input; the three old ones
   still work.
2. Leave the host idle until it exits (10 min with no hosted shell), open a
   new terminal: works; no `unknown id` in `journalctl --user -u
   terax-remote`.
3. Shell picker: one `bash`, one `sh`, `rbash` separate.
4. `/app` → Settings → General: `N running · v0.9.9-dy`; "Stop all" works
   from the phone.
