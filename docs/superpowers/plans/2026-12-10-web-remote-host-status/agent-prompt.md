# Handover: background terminals in the web remote show what is true

You are working in `/home/dy/code/terax-ai` on branch `dydev`. Another agent
reviews your work afterwards against the code, so report what you actually
ran.

## Goal

On `/app` (a browser through `terax --remote-serve`), Settings → General →
"Background terminals" must show the host's real state and let the user turn
it on or off and press "Stop all". Today it says "not available in this
build" and the switch fails with "Command is not allowed".

Read `docs/superpowers/plans/2026-12-10-web-remote-host-status/plan.md`
first. It has the cause (with file:line), the decisions, the four tasks and
the checks. Do the tasks in order. The user already approved the policy
change in Task 1; do not widen it to any other command.

## Done means

- `host_status`, `host_detached` are `Read`; `host_set_enabled`,
  `host_stop_all` are `Control`, all still behind the app grant, with two new
  policy tests.
- `HostBridge` does nothing in the remote runtime.
- The Settings row shows the error text when the status cannot be read, and
  "not available in this build" only when the status says so.
- Every check in plan Task 4 run, with its exit code in your report.
- Nothing else changed.

## Rules for this machine (all of them hold)

- **Never restart, stop or signal `terax-remote` or any `terax-host-*`
  unit.** The user restarts at the end. Never `pkill`/`killall terax`, never
  kill Xvfb, never touch Orca processes, never run `terax --help`, never
  `pkill -f` with a pattern that matches your own command line.
- Do not install anything over `~/.local/bin/terax`. Build only; the user or
  the reviewer installs.
- Do not `git stash`; another agent may be working in this tree.
- Formatting: never run `cargo fmt`, `biome --write` or `biome check
  --write`. Format only the lines you wrote. Biome already reports issues on
  lines you did not touch; leave them.
- Builds and tests: `free -m` must show more than 4 GB available before you
  start; `cargo -j 2`; never run cargo and vitest at the same time; run heavy
  commands under
  `systemd-run --user --scope -q --working-directory=$PWD -p MemoryMax=7G`;
  run cargo tests with `umask 022`.
- No dev Tauri app while the installed Terax is running, unless it uses
  `tauri.dev.conf.json` (identifier `app.crynta.terax.dev`). This task does
  not need one.
- Size limit: `src-tauri/target/release/terax` ≤ 21,122,192 bytes.
- Ask before adding a dependency or changing an on-disk format; this task
  needs neither.
- Keep private hosts, domains and email addresses out of the repo.

## Commit

Commit only when the user asks. If asked:

- Run `trail check` first. A conflict that is only a word match goes in the
  commit message as one sentence.
- Stage your own files by path. Never stage `.omc/` or the root `MEMORY.md`.
- One commit, for example
  `fix(web-remote): a browser with app access sees and controls the terminal host`.
- If the session found something the code cannot tell the next person, save
  it with `trail note` and commit it with the change.

## Report back

A short table: each task, done or not, the file:line you changed, the check
you ran, and its exit code and pass/fail count. List anything you skipped
and why. Do not claim the live check (plan Task 5); that is the user's.
