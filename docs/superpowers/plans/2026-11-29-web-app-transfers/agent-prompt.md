# Task: web-app file and folder transfers (upload files and folders, download files and folders as zip)

You are working in the Terax repo: Tauri 2, with Rust in `src-tauri/` and
React/TS in `src/`.

- Working copy: `D:\Github\agent-workspace\terax-ai`. The machine is Windows.
- Branch: **`dydev`**. Everything stays on this branch; do not create others.

## Read first, in full

1. **`docs/superpowers/plans/2026-11-29-web-app-transfers/plan.md`**: your
   plan. It covers:
   - the goal table and what the code has today, with file:line;
   - the best practices, the protocol design and the UI;
   - the **settled decisions D1–D4** (do not ask the user again);
   - Tasks 1–8 and the risks.
2. The learnings in `.trail/learnings/`, especially:
   - `a-booting-app-page-nearly-uses` (the rate limit; why transfers need
     their own budget);
   - `a-browser-session-can-never-manage` (how `policy.rs` classes work and
     what must never be loosened);
   - `the-status-bar-s-host-resource` (how a new command is registered,
     classified and tested).

   Use `trail ask` or `graft ask` before grepping; `trail skeleton <file>`
   for a file's API.

Code to know before Task 2:
- `src-tauri/src/modules/web_remote/server.rs`: the route table (around
  line 200 for `/scheme/`, line 396 for `/api/app/*`); `Body` type at
  line 152.
- `src-tauri/src/modules/web_remote/app/invoke.rs`:
  - `handle_invoke`, which has the session, device, grant and policy
    checks to extract and reuse;
  - `read_limited` and `max_body_for`.
- `src-tauri/src/modules/web_remote/app/audit.rs`: the per-device command
  rate limiter.
- `src-tauri/src/modules/web_remote/app/policy.rs`: command classes and their
  tests, including `every_command_in_generate_handler_is_classified`.
- `src-tauri/src/modules/fs/mutate.rs`:
  - `validate_upload_name`, `upload_file`, `fs_upload_file`;
  - `resolve_authorized_root`, `note_changed_in`.
- `src-tauri/src/modules/fs/assets.rs`:
  - `asset_grant`, `respond`, `readable_in`;
  - `asset_type`, the media-only filter that breaks today's download.
- `src-tauri/crates/terax-workspace-core/src/workspace.rs`: the `Workspace`
  trait, especially `import`, `read_dir`, `metadata` and `read`.
- `src/modules/explorer/FileExplorer.tsx` (the browser drop handler, about
  lines 833-855) and `src/modules/explorer/lib/contextActions.ts`
  (`downloadRemoteFile`).
- `src/modules/explorer/lib/useExplorerFileDrop.ts`: `dirAt` and
  `externalTargetDir`, the folder-under-pointer logic to reuse.

## Order

Do **Task 1 → 8** in order.
- Each task is test first: RED, then GREEN.
- After each finished task, run `trail check`, then **commit and push to
  `dydev` without asking**.
- Update the plan's **Status** line in the same commit, naming the tasks
  done.

Before Task 4, add the `zip` crate exactly as D1 says:

    cargo add -p terax zip --no-default-features --features deflate-flate2

It is run from `src-tauri/`. Check its API in
`~/.cargo/registry/src/*/zip-*/src/write.rs`, because the crate changes
between majors. `sysinfo` 0.40 surprised the last session the same way.

## How to test

- Rust: `cd src-tauri && cargo test --lib -q -- <filter>`.
  - Clippy: `cargo clippy --lib -q`, with no new warnings in your files.
  - The full suite once at the end of Task 4.
- TS: `pnpm exec vitest run <path>`.
  - Typecheck: `pnpm exec tsc --noEmit -p .`.
  - Lint: `pnpm exec biome lint <files>`. Compare with HEAD
    (`git stash`, lint, `git stash pop`); only new findings count.
- Unix-only behaviour (symlinks, permissions, the zip of an unreadable file)
  must run on Linux too. Use aspirexc:
  - `ssh -o BatchMode=yes dy-aspire`;
  - a git worktree `~/wt-transfers` on `dydev`, with
    `CARGO_TARGET_DIR=$HOME/wt-transfers-target`;
  - `cargo test --lib -q -- <filter>`;
  - remove the worktree afterwards.

## Live checks (Task 8)

Deploy on aspirexc:

    cd ~/terax-ai && git pull -q --ff-only
    bash /tmp/terax-build.sh > ~/tmp/terax-build.log 2>&1
    systemctl --user stop terax-remote
    install -m755 ~/terax-ai/src-tauri/target/release/terax ~/.local/bin/terax
    systemctl --user start terax-remote

Then poll `http://100.84.56.62:7681/logo.png` until it returns 200. Don't
use `set -e` with curl; add `|| true`.

- **Restarting `terax-remote` closes every shell it hosts. Tell the user and
  get a yes before each restart.**
- **Browser:** use fastmcp-browser (Brave instance, device "Lenovo laptop").
  Its limits:
  - it cannot type into terminals;
  - Radix menus are unreliable;
  - `browser_evaluate` is blocked by the page's CSP;
  - a tab opened in the background has `visibilityState` hidden: focus it
    with `browser_focus`.
- **Playwright:** the pairing cookie is in `.tmp-pair-state.json` (device
  "Playwright check"). curl calls need `Origin: http://100.84.56.62:7681`
  and `X-Terax-Remote: 1`.
- Run every scenario in the plan's Task 8, and record what you saw in the
  plan.

## Hard rules

- **Never stop, kill or restart any `terax.exe` on this Windows machine.**
  Never touch `D:\Terax\terax.exe`.
- **Never run `pnpm dev:app` or any dev build here without asking.**
- **SSH:** use `ssh -o BatchMode=yes`. Never try failed logins against
  dypod (fail2ban). Don't touch Orca on aspirexc (port 6768), and never set
  `TERAX_REMOTE_SPIKE`.
- Package manager: pnpm only.
- Formatting:
  - Never run `cargo fmt` on the crate.
  - Never run `biome format --write` on existing files.
- Keep each file's line endings: many are CRLF. Bash heredocs drop
  backslashes, so write code that contains `\\` with the Write or Edit tool.
- Do not run the full cargo suite and the full vitest suite at the same
  time.
- Built-in WebSearch and WebFetch are not allowed; use the MCP web-access
  tools. The user's email is private.
- Never merge to `main`, tag, release or open a PR. Do not trigger GitHub
  Actions.
- Ask the user before:
  - adding any dependency other than `zip`;
  - making any command in `policy.rs` less strict;
  - weakening pairing, grants, Host/Origin checks, `X-Terax-Remote` or CSP.

  The upload and download routes must pass the **same** gate as
  `/api/app/invoke`: upload is class `Write`, download is class `Read`.
- Never loosen the command rate limiter to make transfers fit. Transfers get
  their own budget, as the plan says.

## Commits and learnings

- Commit messages end with:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
- Run `trail check` before every commit.
- Learnings: `trail note --title "<plain words>"`, with the text on stdin
  under `## Decided`, `## Tried and ruled out`, `## Watch out` and an
  `In the code:` line. Commit the learning with the change.
- At least two learnings:
  - the staging-then-`import` upload design: why it gives atomic folders,
    "name copy" and SSH support;
  - the `readEntries` 100-per-batch trap, together with why downloads left
    the asset scheme (`asset_type` is media-only).

## Report

When done, or if blocked, report in Indonesian:
- the commits, one line each;
- the test counts;
- the live check results per scenario;
- anything you could not do, and why.
