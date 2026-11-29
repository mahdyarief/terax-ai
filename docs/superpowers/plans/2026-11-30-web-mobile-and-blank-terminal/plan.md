# Terax web: blank terminals, mobile-ready Monitor + App, deleting other devices

## Context
The user tests Terax's browser pages, the Monitor (`/monitor`) and the full App (`/app/`), from a phone-size screen. They are served by `terax-remote` on aspirexc at http://100.84.56.62:7681. Four problems:

1. **Blank terminal on /app:**
   - Sometimes the terminal shows nothing (no `dy@aspirexc:~/code$` prompt) and won't take typing.
   - Only a browser reload fixes it. After the reload a "Bringing <space> back… Moving its tabs and terminals to this window" toast appears.
   - The user wants a loading state where waiting is needed, and the terminal must recover without a reload.
2. **No Monitor ↔ App switcher on mobile**, and the screen edges look cut off.
3. **Make Monitor and App both usable on mobile:** evaluate and review responsiveness, then fix.
4. **A browser can delete other paired devices, never itself.**
   - The user chose this explicitly.
   - It loosens the earlier learning `.trail/learnings/2026-11-28-a-browser-session-can-never-manage-mahdy.md`.
   - Grants and pairing stay desktop-only.

Status when this plan was written:
- dydev HEAD is 9ade27f, pushed.
- These are built on aspirexc but NOT yet installed (the restart is pending the user's yes): PDF/CSP (9ade27f), Copy Path (83a4089), storage in the status bar (dcb0327), boot theme (59cda3e), PTY resync (d3a2fac, which is deployed).

## Time budget: one hour per phase
The whole plan comes to about 90 minutes, so it runs in two one-hour phases. Phase A goes first and ends with a deploy the user can test. Phase B is the next hour.

**Phase A (60 min):**

| Step | What | Minutes |
|---|---|---|
| A1 | Section 0: reproduce the blank terminal, fix the cause, pane overlay, tests | 25 |
| A2 | Section 1: delete another device (endpoint, UI, tests, learning) | 12 |
| A3 | Section 2: Monitor on mobile (header, switcher, safe areas, touch targets, drawer width) | 10 |
| A4 | Section 3, first part: `viewport-fit`, `h-dvh`, status bar (switcher first, icon-only when narrow), `overscroll-behavior` | 8 |
| A5 | Build on aspirexc, ask for the restart, deploy, quick check in Brave | 5 |

**Phase B (60 min):**

| Step | What | Minutes |
|---|---|---|
| B1 | Section 3, the rest: `useNarrowViewport`, sidebar as an overlay drawer when narrow | 20 |
| B2 | Section 3, the rest: touch scrolling and long-press selection in the /app terminal | 15 |
| B3 | Section 3, the rest: the resource card and switcher hint open on tap | 8 |
| B4 | Section 4: full responsive review at 390×844, checklist report | 10 |
| B5 | Build, ask for the restart, deploy, verify | 7 |

**Rules for the budget:**
- Keep each step time-boxed.
- If a step runs over by more than 10 minutes, commit what works, write the rest down as a follow-up, and move on.
- A1 has priority: if it needs more time, take it from A3/A4 and push those to Phase B.
- Never skip the restart question to save time.

## 0. Blank terminal on /app (do first)

**Evidence**
- Server log (`journalctl --user -u terax-remote`) shows `rescue adopted from=remote-e52bd36a…` at 23:12 and 23:20 on Nov 29. An old relay window's terminals were rescued into `main` when its session retired.
- `src/app/App.tsx` around 2700-2745: `planRemoteSpaces()` (`src/modules/spaces/lib/remoteSpaces.ts`) runs **once** per page (`remoteSpacesPlannedRef`). A space whose `returnTo === windowLabel` that only becomes so after the page booted (the rescue lands later) is never reclaimed. The page keeps showing tabs whose PTYs now live in `main`: blank and dead.
- The reload re-runs the plan and reclaims, hence the "Bringing … back" toast.

**Steps**
1. **Reproduce and confirm**, with Brave through fastmcp-browser (never Playwright) plus `journalctl`:
   - App → Monitor → App;
   - reload twice quickly;
   - a second tab of the same device (superseded);
   - leave the phone idle past the relay grace.

   For each, write down the console and server log lines and which window owns the space (`~/.local/share/app.crynta.terax/terax-spaces.json`, read only).
2. **Fix the cause:**
   - Re-evaluate `planRemoteSpaces` whenever the spaces store changes, not only once. Run it when a space gains `returnTo === windowLabel`, or when the page hosts nothing.
   - Keep it single-flight per space (`useSpaceTransfers.pending`, used by `handleBringSpaceToWindow`).
   - Keep the 20 s "create own space" fallback.
   - Make sure a tab whose PTY moved away is not left mounted as a dead terminal in this window. It must be detached or replaced when the space leaves.
3. **Loading state:**
   - While a terminal pane has no live PTY attachment (initializing, waiting for a handoff or reclaim, resyncing), show an overlay in the pane: spinner plus "Connecting terminal…". Use the existing pane overlay pattern in `src/modules/terminal/TerminalPane.tsx` (the error overlay with Retry).
   - After 10 s, the overlay offers actions instead of hanging:
     - "Bring terminals back", which calls `handleBringSpaceToWindow`, when the space is hosted elsewhere;
     - otherwise "Retry", which calls `respawnGhosttySession` / resync.
   - The terminal input stays disabled while the overlay shows, so keystrokes aren't lost silently.
4. **Tests:**
   - vitest for the re-planning: a space that gains `returnTo` after boot is reclaimed once.
   - vitest for the overlay states, following existing `src/modules/terminal/*.test.tsx` patterns.
5. **Learning:** save one with `trail note` naming the real cause.

## 1. Delete another device from a browser

**Server**
- New `POST /api/devices/forget` with body `{id}` in `src-tauri/src/modules/web_remote/server.rs` `post()` (line ~415). It follows `tabs_action` (~444):
  1. Run `same_client()` (already done at the top of `post`).
  2. Identify the caller with `caller()`. No caller → 401.
  3. Require `caller.grant.app`. Without it → 403.
  4. Refuse `id == caller.id` → 403 "This device can't remove itself."
  5. Unknown id → 404.
  6. Call `deps.devices.revoke(&id)`, then `deps.relay.close_for_device(&id)` when present (as `remote_device_revoke` does in `mod.rs:380-393`).
  7. Write an audit entry with `deps.audit.record(caller.id, caller.name, "remote_device_forget", CommandClass::Control)` (`app/audit.rs:77`).
- `remote_device_update` and `remote_device_revoke` stay `CommandClass::Native` (`app/policy.rs:44-49`). Their test `a_browser_never_manages_remote_access_its_devices_or_the_proxy_ports` must stay green.

**Frontend**
- `src/settings/sections/RemoteSection.tsx` `RemoteSectionInBrowser` (110-217):
  - Add a "Delete" button on rows other than "(this device)".
  - Show a confirm dialog naming the device.
  - Send `fetch("/api/devices/forget", {method:"POST", credentials:"same-origin", headers:{"X-Terax-Remote":"1","Content-Type":"application/json"}, body: JSON.stringify({id})})`.
  - Then refresh the list; show an error toast on failure.
- `DesktopRemoteSection`:
  - "Revoke" becomes "Delete", with a confirm.
  - The toast moves after the invoke succeeds. It fires before it today (307-310).

**Tests**
- Rust in `server.rs` tests: copy `pairing_sets_a_cookie_and_revoking_the_device_ends_its_access` (~1053) and its helpers `serve_for_test`, `post`, `set_cookie`, `raw_request`. Pair two devices and give one the app grant through `deps.devices.update`. Then check:
  - deleting the other device works, and it then gets 401 on `/api/me`;
  - deleting itself → 403;
  - without the app grant → 403;
  - without the `x-terax-remote` header → 403.
- Frontend: extend `RemoteSection.test.tsx`. Delete appears for others, not for this device.

**Learning**
- `trail note --replaces 2026-11-28-a-browser-session-can-never-manage-mahdy.md`, saying:
  - the user decided a browser with the app grant may delete other devices;
  - it can never delete itself;
  - grants and pairing remain desktop-only.

## 2. Monitor on mobile (`src/web/RemoteApp.tsx`, `src/web/terminal/*`)

**Causes**
- The header (265-293) has all items `shrink-0` and the device name is untruncated.
- `body { overflow: hidden }` (`src/styles/globals.css` ~155) clips it.
- `FullAppLink` (186-193) returns null without the app grant.

**Fixes**
- **Header:**
  - Add `min-w-0 overflow-hidden` on `<main>` and the header.
  - Make the device name `truncate`, hidden below `sm` and shown in the Tabs drawer instead.
  - Put the switcher first among the right-side items.
- **Switcher:**
  - Replace `FullAppLink` with a "Monitor | App" pill matching `src/modules/web-remote/ModeSwitcher.tsx`. Extract a shared presentational component if clean.
  - Without the app grant, "App" is disabled and a tap shows "Allow App for this device on the desktop".
  - Update `src/web/FullAppLink.test.tsx` accordingly.
- **Safe areas:** use `env(safe-area-inset-*)` padding.
  - Header: top and sides.
  - Drawer: sides.
  - Zoom bar (`RemoteTerminal.tsx` 308-332) and `TypingBar.tsx`: bottom.
- **Touch targets:** tab close and zoom buttons at least 36px tall under `@media (pointer: coarse)`.
- **Drawer:** `w-72` becomes `w-[85vw] max-w-72`.

## 3. App (/app) on mobile
- **Hook:** add `useNarrowViewport()` in `src/lib/` (`matchMedia("(max-width: 767px)")`, with a change listener) and a test.
- **Viewport:** `index.html` viewport gets `viewport-fit=cover`.
- **Height:**
  - `App.tsx:3029` root changes from `h-screen` to `h-dvh` (keep a 100vh fallback for old browsers).
  - The same in `src/settings/SettingsApp.tsx:152`.
- **Status bar** (`src/modules/statusbar/StatusBar.tsx`):
  - Right group: `ModeSwitcher` first, and it never shrinks.
  - When narrow:
    - ResourceUsagePill shows the icon only;
    - the AgentStatusPill label is hidden;
    - AiOpenButton is icon-only, without the shortcut hint.
  - Left group gets `min-w-0 overflow-hidden`.
  - Bottom padding uses `env(safe-area-inset-bottom)`.
- **Sidebar** (`App.tsx` ~3065-3164, `src/app/useSidebarPanel.ts`):
  - When narrow, render the sidebar as an overlay drawer (`absolute inset-y-0 left-0 z-30 w-[85vw] max-w-80` plus a backdrop), not a ResizablePanel.
  - It is toggled by the existing sidebar button, starts closed, and closes after a file is opened.
  - The desktop layout is untouched.
- **Touch** (`src/modules/terminal/**/TerminalSelectionController.ts` ~151):
  - For `pointerType === "touch"`, don't preventDefault or start a selection.
  - A vertical swipe scrolls the scrollback through the wheel path.
  - A long press (about 500 ms) starts a selection.
  - Add `touch-action` on the terminal container.
- **Tap instead of hover:** the resource card (`ResourceUsagePill.tsx`) and the ModeSwitcher hint open on tap when `pointer: coarse`.
- **CSS:** `overscroll-behavior: none` on body.

## 4. Evaluate and review responsiveness
- Before and after each part, open `/monitor` and `/app` in Brave via fastmcp-browser at about 390×844 (resize the window if fastmcp has no viewport control).
- Take screenshots:
  - header and status bar;
  - drawer open and closed;
  - typing bar;
  - switcher both ways;
  - Settings → Remote.
- Confirm nothing is clipped horizontally.
- Report a checklist (fixed / follow-up) in Indonesian.

## Order and commits
Follow the time budget: Phase A (A1 to A5), then Phase B (B1 to B5). Each step is one commit, pushed to dydev, with `trail check` before every commit. Each phase ends with its own build, its own restart question and its own deploy.

Then:
1. Pull and build on aspirexc: `cd ~/code/terax-ai && git pull --ff-only && ~/code/terax-build.sh > ~/code/terax-build.log 2>&1`.
2. **Ask the user for an explicit yes**, then restart: `systemctl --user stop terax-remote && install -m755 ~/code/terax-ai/src-tauri/target/release/terax ~/.local/bin/terax && systemctl --user start terax-remote`.
3. Poll `/logo.png` for 200.
4. Verify live in Brave.

## Verification
- **Rust:** `cargo test --lib -q -- web_remote` on Windows. Run the unix-only tests (pty) in an aspirexc worktree under `~/code/wt-review` with `CARGO_TARGET_DIR=$HOME/code/wt-review-target`, then remove the worktree.
- **Frontend:** `pnpm exec vitest run` on the touched folders, plus `pnpm exec tsc --noEmit -p .`. Check `pnpm exec biome lint <files>` against HEAD (stash-compare).
- **Live, after the approved restart, in Brave at phone width:**
  - App → Monitor → App and reload: the terminal shows its prompt and takes typing without a manual reload; the overlay appears only while connecting.
  - Delete another device from /app Settings → Remote: it is gone, and the Delete button is absent for this device.
  - The switcher is visible on both pages.
  - The /app status bar is visible.
  - The sidebar opens as a drawer.
  - Swiping scrolls the terminal.
  - Tapping the resource pill opens the card.
  - Nothing is cut at the edges.

---

## Handover prompt for the executing agent

Paste this to the agent that carries the plan out.

````
You are continuing work on the Terax fork at D:\Github\agent-workspace\terax-ai, branch dydev (Tauri 2; Rust in src-tauri/, React/TS in src/). Report to the user in Indonesian.

Read the full plan first: docs/superpowers/plans/2026-11-30-web-mobile-and-blank-terminal/plan.md.
Follow its "Time budget" section. This session is Phase A (60 minutes): A1 blank terminal → A2 delete device → A3 Monitor mobile → A4 /app height and status bar → A5 build and deploy (ask for the restart first). Each step is one commit, pushed to dydev. Keep the steps time-boxed. If a step runs more than 10 minutes over, commit what works, note the rest as a follow-up and move on. A1 has priority. Phase B (B1 to B5: sidebar drawer, touch scrolling, tap cards, full review) is the next hour; start it only when the user asks.

## Where things stand
- dydev HEAD 9ade27f, pushed. Already built on aspirexc but NOT installed yet (the restart waits for the user's yes):
  - 9ade27f: PDFs render in /app (asset responses have no CSP, SAMEORIGIN framing).
  - 83a4089: Copy Path / Copy Relative Path fixed.
  - dcb0327: storage in the status bar.
  - 59cda3e: boot screen follows the theme.
- Server: aspirexc (`ssh -o BatchMode=yes dy-aspire`), user service `terax-remote`, http://100.84.56.62:7681 (/monitor and /app/).

## The work (details in the plan)
0. Blank terminal on /app.
   - Symptom: no prompt, can't type, only a browser reload fixes it, then a "Bringing <space> back…" toast appears.
   - Lead: `planRemoteSpaces` (src/modules/spaces/lib/remoteSpaces.ts) runs only once per page (`remoteSpacesPlannedRef`, src/app/App.tsx ~2700). A rescue into main that lands after boot ("rescue adopted from=remote-…" in journalctl) is never reclaimed.
   - First reproduce it (App→Monitor→App, quick double reload, second tab, idle phone) and confirm or refute the lead. Then fix the cause.
   - Then add a pane overlay "Connecting terminal…" (pattern: the error overlay in src/modules/terminal/TerminalPane.tsx). After 10 s it offers "Bring terminals back" or "Retry" instead of hanging; input is disabled while it shows.
1. Delete another device from a browser.
   - New `POST /api/devices/forget {id}` in src-tauri/src/modules/web_remote/server.rs `post()`, following the `tabs_action` pattern:
     - same_client check;
     - caller required;
     - `grant.app` required;
     - refuse `id == caller.id` (403);
     - unknown id → 404;
     - `devices.revoke` + `relay.close_for_device`;
     - an audit record.
   - `remote_device_update` and `remote_device_revoke` stay Native (desktop only).
   - UI in src/settings/sections/RemoteSection.tsx:
     - browser rows other than "(this device)" get "Delete" with a confirm;
     - desktop "Revoke" becomes "Delete" with a confirm, and its toast fires only after success.
   - Rust and vitest tests as listed in the plan.
   - Save a learning with `trail note --replaces 2026-11-28-a-browser-session-can-never-manage-mahdy.md`.
   - The user approved this loosening explicitly. It is the ONLY approved one.
2. Monitor on mobile (src/web/RemoteApp.tsx, src/web/terminal/*):
   - Header: min-w-0/overflow-hidden; device name truncated, hidden below sm.
   - A "Monitor | App" switcher replaces FullAppLink. Without the app grant, "App" shows disabled with a hint.
   - env(safe-area-inset-*) padding.
   - Touch targets ≥36px under pointer:coarse.
   - Drawer w-[85vw] max-w-72.
3. /app on mobile:
   - New `useNarrowViewport()` hook.
   - index.html viewport gets viewport-fit=cover.
   - App root and SettingsApp: h-screen → h-dvh.
   - Status bar: ModeSwitcher first and never shrinks. When narrow, the resource, agent and AI items become icon-only.
   - Sidebar becomes an overlay drawer when narrow.
   - Touch in the terminal: a swipe scrolls, a long press selects (TerminalSelectionController.ts ~151).
   - The resource card and switcher hint open on tap.
   - overscroll-behavior: none.
4. Evaluate responsiveness with fastmcp-browser at about 390×844, before and after. Screenshot every surface listed in the plan. Report a fixed/follow-up checklist.

## Hard rules (never break)
- Git:
  - Stay on dydev. Never create branches, merge to main, tag, release or open a PR.
  - Commit and push each finished section without asking.
  - Every commit message ends with: Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  - Run `trail check` before each commit. Save learnings with `trail note` and commit them with the change.
- Windows machine:
  - Never stop, kill or restart any terax.exe. Never touch D:\Terax\terax.exe.
  - Never run `pnpm dev:app` or any dev build without asking.
- Tooling and formatting:
  - pnpm only. Never `cargo fmt`. Never `biome format --write` on existing files; compare lint with HEAD.
  - Keep each file's line endings (CRLF where present).
  - Don't run the full cargo and vitest suites at the same time.
- aspirexc:
  - Everything for terax-ai lives under ~/code: repo ~/code/terax-ai, build ~/code/terax-build.sh, log ~/code/terax-build.log, worktree ~/code/wt-review, CARGO_TARGET_DIR=$HOME/code/wt-review-target.
  - Never use /tmp or ~/tmp.
- Restarting terax-remote closes the user's terminals. Get an explicit yes before EACH restart.
- Never edit remote-devices.json or terax-spaces.json while the service runs. Back them up first.
- Ask before adding dependencies, or before weakening pairing, grants, Host/Origin checks, X-Terax-Remote or CSP (beyond the approved endpoint in section 1).
- Never loosen the command rate limiter.
- Don't touch Orca (port 6768). Never set TERAX_REMOTE_SPIKE.
- SSH: keep askpass/passphrase support. Never test failed SSH logins against dypod (fail2ban).
- Browser testing:
  - Use fastmcp-browser (Brave, already paired as "Lenovo laptop"), NEVER Playwright.
  - `browser_type` doesn't reach the terminal canvas: feed output by writing to the shell's /dev/pts/N on the host.
  - Reload by opening the URL with a new query (?r=N).
  - `browser_evaluate` is blocked by the CSP: use browser_snapshot, browser_find or browser_screenshot.
- Never use built-in WebSearch/WebFetch; use the MCP web-access tools.
- The user's email is private. Avoid GitHub Actions.

## Testing and finishing
- Use TDD where practical. Run vitest and `pnpm exec tsc --noEmit -p .` on Windows.
- Run the unix-only Rust tests (pty) in the aspirexc worktree, then remove the worktree.
- After all sections are committed:
  1. Build on aspirexc: `cd ~/code/terax-ai && git pull --ff-only && ~/code/terax-build.sh > ~/code/terax-build.log 2>&1`.
  2. Ask the user for the restart, saying it also installs the pending PDF, Copy Path, storage and boot-theme fixes.
  3. After the yes: `systemctl --user stop terax-remote && install -m755 ~/code/terax-ai/src-tauri/target/release/terax ~/.local/bin/terax && systemctl --user start terax-remote`, then poll /logo.png until it returns 200.
  4. Verify every item in the plan's Verification section in Brave at phone width.
- Report honestly: what passed, what failed, what is left.
````
