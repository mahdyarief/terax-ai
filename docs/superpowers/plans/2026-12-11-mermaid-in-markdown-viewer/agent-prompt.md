# Handover: Markdown preview — Mermaid large view and copy; table copy and download

You are working in `/home/dy/code/terax-ai` on branch `dydev`. Another agent
reviews your work against the code afterwards, so report only what you ran.

Read `docs/superpowers/plans/2026-12-11-mermaid-in-markdown-viewer/plan.md`
first: what exists (with file:line), the decisions, Part A's seven tasks and
Part B's six (tables), and the checks. Do Part A, then Part B, in order. Reuse what the plan names (`useZoomPan`,
`ZoomControls`, `writeClipboardText`, the app's own dialog); do not add a
library.

## Stop and ask the user before

- adding a dependency, a Cargo/npm feature (for example tauri `image-png`)
  or a capability permission (for example `clipboard-manager:allow-write-image`);
- changing a web-remote rule (`src-tauri/src/modules/web_remote/app/policy.rs`).

If the desktop Clipboard API copies PNG fine, none of these is needed.
The one new command the plan allows is `fs_save_export` (Part B Decision 3),
classified `Native`; anything beyond it, ask. The user chose "save beside
the document" over a Save dialog: do not add `tauri-plugin-dialog`.

## Rules for this machine (all of them hold)

- Never restart, stop or signal `terax-remote` or any `terax-host-*` unit.
  Never `pkill`/`killall terax`, never kill Xvfb, never touch Orca processes,
  never run `terax --help`, never `pkill -f` with a pattern matching your own
  command line.
- Do not install anything over `~/.local/bin/terax`. Build only.
- No dev Tauri app unless it uses `tauri.dev.conf.json` (identifier
  `app.crynta.terax.dev`); at most one dev app and one headless browser at a
  time, and stop them when done.
- Do not `git stash`; another agent may be working in this tree.
- Formatting: never run `cargo fmt`, `biome --write` or `biome check
  --write` on a file you did not create. Format only the lines you wrote.
- `free -m` > 4 GB available before builds; never run cargo and vitest at the
  same time; heavy commands under
  `systemd-run --user --scope -q --working-directory=$PWD -p MemoryMax=7G`;
  `umask 022`.
- Size limit: `src-tauri/target/release/terax` ≤ 21,122,192 bytes if you do
  a release build. Mermaid stays lazily loaded (`loadMermaid`); the viewer
  and export code load only when a diagram is shown.
- Keep private hosts, domains and email addresses out of the repo.

## Commit

Commit only when the user asks. If asked: `trail check` first, stage your
own files by path (never `.omc/` or the root `MEMORY.md`), two commits,
`feat(markdown): open a Mermaid diagram large, zoom it, copy it as PNG or SVG`
and `feat(markdown): copy and download a table as CSV, Markdown or PNG`, each
ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Save a
learning with `trail note` for anything the code cannot tell (for example
whether WebKitGTK's Clipboard API took `image/png`), and commit it with the
change.

## Report back

A table: each task (A1–A7, B1–B6), done or not, what B1 found, files changed, tests added, each check with
exit code and counts. Say which clipboard path the desktop PNG copy uses and
how you know. List the manual checks for the user; do not claim them.
