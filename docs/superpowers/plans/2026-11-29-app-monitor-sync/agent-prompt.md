# Task: /app loses nothing when its page goes away (Phase 2)

You are working in the Terax repo: Tauri 2, with Rust in `src-tauri/` and
React/TS in `src/`.

- Working copy: `D:\Github\agent-workspace\terax-ai`. The machine is Windows.
- Branch: **`dydev`**. Everything stays on this branch; do not create others.

## Read first, in full

1. **`docs/superpowers/plans/2026-11-29-app-monitor-sync/phase-2.md`**: the
   plan. It has the goal, the design, the settled decisions, Tasks 1–7 and
   the risks. The decisions there are settled; do not ask the user again.
2. `docs/superpowers/plans/2026-11-29-app-monitor-sync/plan.md`: Phase 1
   (done), and the four bugs it fixed.
3. `docs/superpowers/plans/2026-11-28-web-remote-full-app/plan.md`: how the
   browser bridge works (relay windows, sessions, invoke policy).
4. `.trail/learnings/`, especially
   `2026-11-28-a-browser-page-must-never-reuse-mahdy.md`. Use `trail ask`
   or `graft ask` before grepping.

Code to know before starting:
- Handoff:
  - `src-tauri/src/modules/pty/handoff.rs` (prepare, detach, attach, commit,
    rollback);
  - `src-tauri/src/modules/pty/mod.rs` (`cleanup_webview`, `pty_attach`);
  - `src-tauri/src/modules/pty/attachment.rs`.
- Sessions: `src-tauri/src/modules/web_remote/app/sessions.rs`
  (`RelayHost`, `create_or_reuse`, `sweep_expired`, `close_for_device`,
  `spawn_reaper`).
- Frontend, in `src/app/App.tsx`:
  - the `SPACE_TABS_MOVED_EVENT` handler (target side);
  - `handOffSpace`;
  - the Monitor leave handler;
  - the `planRemoteSpaces` effect.
- Frontend libraries:
  - `src/modules/spaces/lib/serialize.ts`;
  - `src/modules/spaces/lib/useSpacePersistence.ts`;
  - `src/modules/spaces/lib/remoteSpaces.ts`.

## Hard rules

- **Never stop, kill or restart any `terax.exe` on this Windows machine**,
  and never touch `D:\Terax\terax.exe`.
- **Never run `pnpm dev:app` or any dev build here without asking.** Live
  checks run on aspirexc only.
- Package manager: pnpm only.
- Formatting:
  - Never run `cargo fmt` on the crate.
  - Never run `biome format --write` on existing files.
  - Compare `biome lint` findings with HEAD; CRLF and format findings are
    noise.
- Do not run the full cargo suite and the full vitest suite at the same
  time.
- Built-in WebSearch and WebFetch are not allowed. Use the MCP web-access
  tools if you need the web.
- The user's email is private.
- Never merge to `main`, tag, release or open a PR. Do not trigger GitHub
  Actions.
- Ask the user before:
  - adding any dependency (Rust or npm);
  - making any command in `policy.rs` less strict than the plan says
    (`remote_rescue_done` is Native, `pty_instance_id` is Read);
  - weakening pairing, grants, Host/Origin checks, `X-Terax-Remote` or CSP.

## How to work

- Follow the task order in the plan: **1 → 2 → 3 → 4 → 5 → 6 → 7**.
- One task = one commit. Write the test first: RED, then GREEN.
  Run the narrow tests per task:
  - `cargo test --lib -- <module>` from `src-tauri/`;
  - `pnpm exec vitest run <dir>`;
  - `pnpm exec tsc --noEmit -p .`.
  Run the full suites (cargo, then vitest, one after the other) before
  Task 7.
- Tick the plan's checkboxes and update its **Status** line in the same
  commit.
- After each finished task, **commit and push to `dydev` without asking**.
  Commit messages end with:
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
- Run `trail check` before every commit.
- When a task settles a non-obvious cause or decision, write a learning:
  - command: `trail note --title "<plain words>"`;
  - text on stdin, with `## Decided`, `## Tried and ruled out`,
    `## Watch out` and an `In the code:` line;
  - commit it with the change.
- When a file has CRLF line endings, keep them. Python edits that
  normalise `\r\n` and restore it are fine. Watch out: bash heredocs drop
  backslashes, so write TS/Rust that contains `\\` with the Write or Edit
  tool.

## Deploy and verify (aspirexc)

- When: after Task 5 (a smoke check) and for Task 7.
- **Restarting the service closes every terminal open there. Tell the user
  before each restart.**
- Steps:
  1. `ssh -o BatchMode=yes dy-aspire`. Never try failed logins: fail2ban
     is on.
  2. `cd ~/terax-ai && git pull -q --ff-only`.
  3. `bash /tmp/terax-build.sh > ~/tmp/terax-build.log 2>&1`.
  4. `systemctl --user stop terax-remote && install -m755 src-tauri/target/release/terax ~/.local/bin/terax && systemctl --user start terax-remote`.
- The listener takes about 30 s after start. Poll
  `curl -s -o /dev/null -w "%{http_code}" http://100.84.56.62:7681/logo.png`
  until it returns 200.
- Logs are in `~/.local/share/app.crynta.terax/logs/Terax.log` and
  `journalctl --user -u terax-remote`. The spaces registry and saved tabs are
  in `~/.local/share/app.crynta.terax/terax-spaces.json`.
- Never set `TERAX_REMOTE_SPIKE` on the service, and do not touch Orca
  (port 6768).
- The Lenovo laptop's Chrome is paired as "Lenovo laptop" with `input`,
  `tabs` and `app`. Drive it through `fastmcp-browser`:
  - `/app`: `http://100.84.56.62:7681/app/`;
  - `/monitor`: `http://100.84.56.62:7681/monitor`.
- That browser is **the user's real Chrome**, and the user may be using it.
  If tabs disappear in the middle of a check, ask the user before calling it
  a bug.
- What `fastmcp-browser` can and cannot do:
  - **It cannot**:
    - type into a terminal (`browser_type` does not reach the PTY);
    - open Radix menus (the "New tab" menu, Settings tabs);
    - run `browser_evaluate` on `/monitor`, where CSP blocks it.
  - **It can**:
    - click links and buttons by selector, for example
      `a[href='/monitor']` and `a[href='/app/']`;
    - read text with `browser_inspect` (`[role='tablist']`, `nav`);
    - read the network log (`browser_network`, which has no response
      bodies).
- Evidence is the shell PIDs on aspirexc, tab counts, and log lines. Compare
  the PIDs from before and after each scenario.

## When done

Report to the user **in Indonesian**:
- what each scenario showed;
- what changed in the policy (`pty_instance_id` Read,
  `remote_rescue_done` Native);
- what is still open;
- how many times you restarted the service.
