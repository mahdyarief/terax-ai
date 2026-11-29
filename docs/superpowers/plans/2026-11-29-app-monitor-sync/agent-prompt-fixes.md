# Task: fix the Phase 2 review findings, then run the Phase 2 live checks

You are working in the Terax repo: Tauri 2, with Rust in `src-tauri/` and
React/TS in `src/`.

- Working copy: `D:\Github\agent-workspace\terax-ai`. The machine is Windows.
- Branch: **`dydev`**. Everything stays on this branch; do not create others.

## Read first, in full

1. **`docs/superpowers/plans/2026-11-29-app-monitor-sync/phase-2-fixes.md`**:
   your plan. It covers fixes A, B and C, step D, the exact problems and
   decisions, and how to run unix-only tests on aspirexc. The decisions there
   are settled; do not ask the user again.
2. `docs/superpowers/plans/2026-11-29-app-monitor-sync/phase-2.md`: the
   Phase 2 design. Its Task 7 lists the live scenarios for step D.
3. `docs/superpowers/plans/2026-11-29-app-monitor-sync/plan.md`: Phase 1,
   and the four bugs it fixed.
4. The learnings in `.trail/learnings/` dated 2026-11-28 and 2026-11-29,
   especially:
   - `a-browser-page-must-never-reuse`;
   - `a-destroyed-relay-window-must-spare`;
   - `the-server-rescues-a-relay-s`.

   Use `trail ask` or `graft ask` before grepping.

Code to know:
- `src/app/App.tsx`:
  - the `SPACE_RESCUE_EVENT` listener;
  - the `SPACE_TABS_MOVED_EVENT` handler;
  - `handOffSpace`.
- `src-tauri/src/modules/pty/mod.rs`: `cleanup_webview`,
  `spares_destroyed_window`, `rescue_prepare` and `rescue_rollback`.
- `src-tauri/src/modules/pty/handoff.rs` and `attachment.rs`: the handoff
  phases and rollback.
- `src-tauri/src/modules/pty/session.rs`: the failing replay test (fix C).
- `src-tauri/src/modules/web_remote/app/sessions.rs`: `rescue_relay` and
  `RescueWaiters`.

## Order

Do **A → B → C → D**.
- Each fix is one commit, test first (RED, then GREEN).
- After each finished fix, **commit and push to `dydev` without asking**.
- Tick its checkboxes in `phase-2-fixes.md` in the same commit.

## Hard rules

- **Never stop, kill or restart any `terax.exe` on this Windows machine.**
  Never touch `D:\Terax\terax.exe`.
- **Never run `pnpm dev:app` or any dev build here without asking.**
- Package manager: pnpm only.
- Formatting:
  - Never run `cargo fmt` on the crate.
  - Never run `biome format --write` on existing files.
  - Compare `biome lint` findings with HEAD; CRLF and format findings are
    noise.
- Do not run the full cargo suite and the full vitest suite at the same
  time.
- Keep each file's line endings: many are CRLF. Bash heredocs drop
  backslashes, so write code that contains `\\` with the Write or Edit tool.
- Built-in WebSearch and WebFetch are not allowed; use the MCP web-access
  tools. The user's email is private.
- Never merge to `main`, tag, release or open a PR. Do not trigger GitHub
  Actions.
- Ask the user before:
  - adding any dependency;
  - making any command in `policy.rs` less strict;
  - weakening pairing, grants, Host/Origin checks, `X-Terax-Remote` or CSP.

## Commits and learnings

- Commit messages end with:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
- Run `trail check` before every commit.
- Learnings: `trail note --title "<plain words>"`, with the text on stdin
  under `## Decided`, `## Tried and ruled out`, `## Watch out` and an
  `In the code:` line. Commit the learning with the change.
- The plan asks for at least two: one for B (why `Detached` is spared only
  for rescues), and one for C (unix-only PTY tests must run on Linux).

## Tests

- Windows, per fix: the narrow tests.
  - `pnpm exec vitest run src/app src/modules/spaces`;
  - `pnpm exec tsc --noEmit -p .`;
  - from `src-tauri/`: `cargo test --lib -- pty` and
    `cargo test --lib -- web_remote`.
- **Unix-only Rust tests** (`#[cfg(all(test, unix))]`, which includes every
  PTY handoff test) do not run on Windows. Run them on aspirexc in
  `~/wt-fix` with `CARGO_TARGET_DIR=$HOME/wt-fix-target`, exactly as in
  `phase-2-fixes.md`, "Running the unix-only Rust tests". Never build in
  `~/terax-ai` before step D.
- Before step D: one full cargo run, then one full vitest run, on Windows.
  On aspirexc, all of `pty::` and `web_remote::` must pass. Then remove
  `~/wt-fix` and its target dir.

## Step D: deploy and live checks (aspirexc)

- **Restarting the service closes every terminal open there. Tell the user
  before each restart**, and say how many restarts you expect.
- Steps:
  1. `ssh -o BatchMode=yes dy-aspire`. Never try failed logins: fail2ban
     is on.
  2. `cd ~/terax-ai && git pull -q --ff-only`.
  3. `bash /tmp/terax-build.sh > ~/tmp/terax-build.log 2>&1`.
  4. `systemctl --user stop terax-remote && install -m755 src-tauri/target/release/terax ~/.local/bin/terax && systemctl --user start terax-remote`.
- The listener takes about 30 s after start. Poll
  `curl -s -o /dev/null -w "%{http_code}" http://100.84.56.62:7681/logo.png`
  until it returns 200.
- Never set `TERAX_REMOTE_SPIKE`, and do not touch Orca (port 6768).
- Evidence for every scenario:
  - **Shell PIDs, before and after.** Run
    `pgrep -P $(pgrep -u dy -x terax | head -1) -a | grep bash`.
  - **Tab counts.** In `/app`, read `[role='tablist']`; in `/monitor`,
    read `nav`.
  - **Log lines.** In `~/.local/share/app.crynta.terax/logs/Terax.log`,
    look for `rescue`, `rollback` and `pty closed`.
  - **The registry.** Check `~/.local/share/app.crynta.terax/terax-spaces.json`
    (host and `returnTo`).
- Run every scenario of `phase-2.md` Task 7:
  - reload;
  - closed tab plus a 75 s wait;
  - second tab;
  - new shell just before leaving;
  - Monitor round trip ×3.
- Tick each scenario with what you observed, in one line.

### The browser

- The Lenovo laptop's Chrome is paired as "Lenovo laptop" with `input`,
  `tabs` and `app`. Drive it through `fastmcp-browser`:
  - `/app`: `http://100.84.56.62:7681/app/`;
  - `/monitor`: `http://100.84.56.62:7681/monitor`.
- It is **the user's real Chrome**, and the user may be using it. If tabs
  disappear or close in the middle of a check, ask the user before calling
  it a bug.
- What `fastmcp-browser` cannot do:
  - type into a terminal;
  - open Radix menus (the "New tab" menu, Settings tabs);
  - run `browser_evaluate` on `/monitor` (CSP).
- What it can do:
  - click by selector, for example `a[href='/monitor']` and
    `a[href='/app/']`;
  - read text with `browser_inspect`;
  - read the network log.
- When a scenario needs something the tool cannot do, ask the user to do
  that one step. Examples: opening a new terminal tab, or closing the
  browser tab.

## When done

- Update the Status lines in `phase-2-fixes.md`, `phase-2.md` and `plan.md`.
- Report to the user **in Indonesian**:
  - what each fix changed;
  - the test results, with commands;
  - what each live scenario showed;
  - how many times you restarted the service;
  - anything found but not fixed.
