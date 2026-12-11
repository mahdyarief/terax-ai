# Handover: make CI green on PR #25 (dydev → main)

You are working in `/home/dy/code/terax-ai` on branch `dydev`. Another agent
reviews your work against the code and CI afterwards, so report only what
you ran.

Read `docs/superpowers/plans/2026-12-10-fixes-after-live-check/ci-fixes.md`
first. It names the three failing jobs and the macOS runner queue problem,
with the error lines, the cause and the fix for each. Do items 1, 2, 3, 4 in
order, one commit each.

Do not port the host to Windows or macOS. Item 2 only makes Windows compile
without it, with the in-process fallback and a clear reason in Settings.

## Rules for this machine (all of them hold)

- **Never restart, stop or signal `terax-remote` or any `terax-host-*`
  unit.** Never `pkill`/`killall terax`, never kill Xvfb, never touch Orca
  processes, never run `terax --help`, never use `pkill -f` with a pattern
  that matches your own command line.
- Do not install anything over `~/.local/bin/terax`.
- Do not `git stash`; another agent may be working in this tree.
- Formatting: never run `cargo fmt`, `biome --write` or `biome check
  --write`. Format only the lines you wrote.
- Builds and tests: `free -m` > 4 GB available before you start; `cargo -j
  2`; never cargo and vitest at the same time; heavy commands under
  `systemd-run --user --scope -q --working-directory=$PWD -p MemoryMax=7G`;
  always `umask 022`.
- `rustup target add` and a single binary in `~/.local/bin` (for example
  `actionlint`) are fine; installing system packages (mingw, fish, …) is
  not. If a local check needs one, skip it and say so.
- Ask before adding a dependency or changing the protocol or an on-disk
  format; none of this needs one.
- Keep private hosts, domains and email addresses out of the repo.

## Commit and push

The user asked for this branch to be pushed and merged, so for this task:

- Before each commit: `trail check` (a word-match conflict gets one sentence
  in the message). Stage your own files by path; never `.omc/` or the root
  `MEMORY.md`. End each message with
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Commit `ci-fixes.md` and this prompt with item 1.
- Item 4 is a workflow with `actions: write`: keep its permissions to what
  the plan lists, and never put event text other than the run id into a
  `run:` line.
- Push to `origin dydev` after the four commits, then watch PR #25's checks
  (`gh pr checks 25 -R mahdyarief/terax-ai`; this `gh` has no `--json` on
  `pr checks`). If a job still fails, read its log
  (`gh run view <run> --log-failed`), fix, push again.
- **Do not merge PR #25.** The reviewer merges after checking.

## Report back

A table per item: files and lines changed, local checks with exit codes, and
the final CI result per job with the run link, and whether the item 4
workflow fired. Name any job you could not
make pass and why.
