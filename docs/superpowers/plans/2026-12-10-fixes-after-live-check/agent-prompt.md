# Handover: fixes from the first live check of background terminals

You are working in `/home/dy/code/terax-ai` on branch `dydev`. Another agent
reviews your work against the code afterwards, so report only what you ran.

## Goal

Read `docs/superpowers/plans/2026-12-10-fixes-after-live-check/plan.md`
first. It has the evidence, the cause with file:line, the decision and the
rejected options for each item. Do them in order:

- **A.** A host terminal id must never collide with an in-process terminal:
  hosted ids live at `1 << 31` and up in the app, and no registry insert
  overwrites a session.
- **B.** The shell picker lists each shell once: dedup on the canonical
  directory plus the file name, so `rbash` stays separate.
- **C.** Finish `2026-12-10-web-remote-host-status`: its biome errors and the
  checks it did not run. The code changes for it are already in the working
  tree (uncommitted); keep them.

Follow the plan's decisions. If one turns out wrong in the code (for
example, a reader of `terax-spaces.json` or the stream framing cannot carry
an id of 2^31 + n), stop and report it instead of picking something else.

## Done means

- A: `app_id`/`wire_id`, `PtyState::insert_new` used by all three inserts,
  `attach` takes the app id, legacy raw ids still attach, the two
  `fetch_max` calls in `hosted.rs` gone, and the four tests in the plan.
- B: the dedup function and its temp-dir test.
- C: biome clean on the five files of that work; the checks it skipped are
  run.
- Every check in the plan's "Checks" section run, each with its exit code
  and pass/fail count in your report.
- Nothing outside these three items changed.

## Rules for this machine (all of them hold)

- **Never restart, stop or signal `terax-remote` or any `terax-host-*`
  unit.** The user restarts at the end. Never `pkill`/`killall terax`, never
  kill Xvfb, never touch Orca processes, never run `terax --help`, never use
  `pkill -f` with a pattern that matches your own command line. Tests that
  start their own host use their own socket; check that they leave no unit
  or process behind.
- Do not install anything over `~/.local/bin/terax`. Build only.
- Do not `git stash`; another agent may be working in this tree.
- Formatting: never run `cargo fmt`, `biome --write` or `biome check
  --write` on the repo or on a file you did not create. The only exception
  is plan item C: `pnpm exec biome check --write` on the two new test files
  (`HostBridge.test.tsx`, `host.test.ts`), one file per command. Format only
  the lines you wrote anywhere else.
- Builds and tests: `free -m` must show more than 4 GB available before you
  start; `cargo -j 2`; never run cargo and vitest at the same time; run heavy
  commands under
  `systemd-run --user --scope -q --working-directory=$PWD -p MemoryMax=7G`;
  always `umask 022` (the last build wrote files with mode 600/700).
- No dev Tauri app is needed; do not start one.
- Size limit: `src-tauri/target/release/terax` ≤ 21,122,192 bytes;
  `terax-agent` ≤ 5,242,880.
- Ask before adding a dependency, changing the remote protocol, or changing
  an on-disk format (the plan keeps `terax-spaces.json`'s schema; new hosted
  leaves only get larger id values).
- Keep private hosts, domains and email addresses out of the repo.

## Commits

Commit only when the user asks. When asked:

- One commit per item, A, B, C, for example
  `fix(pty): a host's terminal ids never collide with in-process ones`,
  `fix(pty): list a shell once when /bin is a link to /usr/bin`,
  `fix(web-remote): a browser with app access sees and controls the terminal host`.
- Run `trail check` before each. A conflict that is only a word match goes in
  that commit message as one sentence.
- Stage your own files by path. Never stage `.omc/` or the root `MEMORY.md`.
  Commit the two plan folders with item C:
  `docs/superpowers/plans/2026-12-10-web-remote-host-status/` and
  `docs/superpowers/plans/2026-12-10-fixes-after-live-check/`.
- Save what the code cannot tell the next person with `trail note`, and
  commit it with its change. Item A is one: why hosted ids start at 2^31, and
  why retrying a colliding open was rejected.

## Report back

A table: item, done or not, the file:line you changed, the test names you
added, each check with its exit code and counts. List what you skipped and
why. Do not claim the live check; that is the user's.
