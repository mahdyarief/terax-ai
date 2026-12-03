# Task: implement the Terax "independent terminals" plan

You are working in the Terax repo: a Tauri 2 desktop terminal with a Rust backend in `src-tauri/`, a React/TS frontend in `src/` and the Ghostty WASM renderer in `packages/ghostty-core`. The working copy is `/home/dy/code/terax-ai` (Linux), on branch **`dydev`** of the fork `mahdyarief/terax-ai`. The user writes in Indonesian; reply in Indonesian. Code, commits and docs are in English.

## What to build
Follow **`docs/superpowers/plans/2026-12-03-independent-terminals/plan.md`**. Read all of it before you start, including "Why the current model keeps breaking" and "Target model".

The goal is that a terminal lives as long as its shell does. Desktop windows, the browser `/app` and the monitor only show a space and send input; none of them can end, hide or strand a shell. Moving a space changes which window shows it, and no PTY moves.

Phase 0 is already committed (`58f17b30`). Work in this order:

1. **Phase 1:** no window close ever kills a shell.
2. **Phase 2a:** Rust becomes the only writer of `terax-spaces.json`.
3. **Phase 2b:** the monitor reads that store and tab ids become global.
4. **Stop before Phase 2c and before Phase 3.** For each, write a short design note covering:
   - types and commands;
   - events;
   - what is deleted;
   - the replacement test for every deleted behaviour.

   Put the note in the plan folder and wait for the user's go-ahead. The plan says both need their own review.

If the code contradicts the plan, stop and say so. Do not change a decision in "Target model" on your own. Ask before:
- adding a dependency;
- changing the on-disk format beyond what a phase states;
- changing a security rule of the web remote (pairing, grants, Host/Origin checks, CSP).

## How to work
- **Read the learnings before you explore.** Run `trail ask "<task>" --source` first; it puts the relevant learnings above the code. The rescue, park, handoff and relay learnings dated 2026-11-17 to 2026-11-30 in `.trail/learnings/` explain why the current code looks the way it does. Read them before touching `pty/mod.rs`, `pty/handoff.rs`, `web_remote/app/sessions.rs` or `src/app/App.tsx`.
- **Commits:**
  - One task is one commit, test first where it adds behaviour (red, then green).
  - In the same commit, tick the task's checkboxes in `plan.md`, and update the plan's **Status** line when a phase ends.
  - Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
  - Stage only your own files, by path. `.omc/` and `MEMORY.md` at the repo root are not yours; never stage them.
- **Before each commit, run `trail check`.** Fix each conflict or explain it in the commit message. Known hits that are already explained: `web_remote/server.rs:1079/1089` (see commit 3216a91e).
- **Pushing:** push to `dydev` when a phase is done. Never merge to `main`, tag, release or open a PR without asking.
- **Learnings:**
  - When a task settles a non-obvious decision or rules out an approach, save a learning: `trail note --title "<decision in plain words>"`.
  - Pass the text on stdin with `## Decided`, `## Tried and ruled out` and `## Watch out`, then an `In the code:` line.
  - Commit the learning with the change. Never edit an existing learning; use `--replaces` only after the user says yes.
- **Docs:** update `docs/remote-serve.md` (and other user docs) when behaviour changes. Terax is published publicly. Never mention the user's private hosts (`dypod`, `aspirexc`), their domains, Cloudflare account details or their email in the repo.

## Verification
- Run cargo, vitest and Terax Dev under `systemd-run --user --scope -q --working-directory=$PWD …`. The session's cgroup task limit is shared with other services, and without the scope you get `pty_open` failures (os error 11) and hangs.
- Rust:
  - `cd src-tauri && cargo test --lib -- <module filters>`;
  - `cargo clippy --lib --tests -- -D warnings`.

  The PTY tests are `#[cfg(all(test, unix))]`. Where the plan asks for it, add command-level tests that would also run on Windows.
- Frontend:
  - `pnpm exec vitest run <files>`, then the full suite once per phase (about 5,300 tests);
  - `pnpm exec tsc --noEmit -p .`;
  - `pnpm exec biome check <your files>`.
- **Never run the full cargo suite and the full vitest suite at the same time;** unrelated tests fail spuriously under that load.
- End-to-end: use `pnpm dev:app` (Terax Dev) for the desktop flows, and a browser on the dev server's `/app` and `/monitor` for the remote ones. A phase is done when its "Done when" line was checked in the real app, not only in tests. Say plainly what you could not check.

## Hard rules
- **Package manager:** pnpm only (`pnpm exec …`). Never npm, npx or yarn.
- **Never run `cargo fmt`** on the crate. Never run `biome format --write` or `biome check --write` on existing files: it rewrites unrelated lines. Fix only what you introduced.
- **Never restart, stop or signal the user's running `terax-remote` service.** It hosts the user's own session, possibly including yours. Restarts happen only at the end, by the user.
- **Never kill or touch Xvfb `:99` or any Orca process.**
- **Never `pkill`/`killall terax`.**
- **Never run `terax --help`**: it launches the GUI app.
- **Never install over the user's binaries in `~/.local/bin`** unless the user asks for a local deploy.
- **SSH:** if you need a remote host, use `ssh -o BatchMode=yes` and never try password logins (fail2ban).

## Code worth reading first
- **PTY lifetime:**
  - `src-tauri/src/modules/pty/mod.rs`: `cleanup_webview` (around line 291), `spares_destroyed_window`, `rescue_prepare`, `close_session`, `pty_attach`, `pty_resize`.
  - `src-tauri/src/modules/pty/attachment.rs`, `handoff.rs`, `hub.rs` (the `rebind` and resync tests named in the plan), `replay.rs`.
- **Window loss:** in `src-tauri/src/lib.rs`, the WindowEvent Destroyed hook (around line 680) emits `spaces:host-changed` with `reason: window-closed`.
- **Relay rescue:** in `src-tauri/src/modules/web_remote/app/sessions.rs`, `AppRelayHost::rescue_relay`, `retire_label`/`retire_labels`, `RescueWaiters` and the reaper. Rescue adoption on the frontend: `src/modules/spaces/lib/rescue.ts` (`planRescue`) and the `spaces:rescue` listener in `src/app/App.tsx`.
- **The view model to copy:** `src-tauri/src/modules/web_remote/stream.rs`. It reads the replay log and types through the writer queue without taking the lease.
- **Tabs and persistence:**
  - `src/modules/tabs/lib/useTabs.ts`;
  - `src/modules/spaces/lib/{store,useSpaces,useSpacePersistence,serialize,crossWindowSync,moveTabsAcrossWindows,remoteSpaces}.ts`;
  - `src/modules/web-remote/publishTabs.ts`;
  - `src-tauri/src/modules/web_remote/tabs.rs` (`TabRegistry`);
  - `src/web/RemoteApp.tsx` (the monitor's `tabKey`).
- **Frontend direction:** upstream is migrating to Solid. Keep new logic in Rust or pure TS with tests, and keep components thin.
