# Terax web: a reload keeps its terminals, "Bring back" becomes smooth, and copy/paste works

## Context
Reloading `/app/` kills every terminal; the page opens new shells about 20 s later. The user wants a reload to keep the terminals running and show them again. "Bring back to this window" also does not feel smooth. A third report: in `/app`, text selected in the terminal and copied pastes as just "P". Everything is in this plan, in four phases:
- A: a reload keeps its shells (about 1 h);
- B: why main never answers, and "Bring back" (about 1.5 h);
- C: long absence and cleanup (about 1 h);
- P: copy and paste (about 45 min).

Then one deploy at the end (step D).

## Evidence (aspirexc, 2026-11-30)
- `~/.local/share/app.crynta.terax/logs/Terax.log` has 4 rescues today, and all 4 failed the same way: `rescue failed label=remote-… : no answer within 15s`. Each is followed by `pty session id=N dropped`, then about 7 s later by `pty opened` for the new page's fresh shells.
- `create_or_reuse` (`src-tauri/src/modules/web_remote/app/sessions.rs`) awaits `retire(label)` (rescue to main, up to `RESCUE_TIMEOUT` = 15 s) before it opens the new relay. That is the delay.
- **App → Monitor fails for the same reason.** At 13:54, three tries in a row each logged `handoff rollback id=… by=remote-e43a21f3952740c9 pty_ids=[14, 16, 17]`: the page handed its spaces to main, main never answered, and the page rolled back. The relay's rescue at 13:56 then failed too (`no answer within 15s`).
- Main's rescue listener (`src/app/App.tsx`, `SPACE_RESCUE_EVENT`) logs on success and on failure via `@tauri-apps/plugin-log`. Neither line has ever appeared; no frontend line from main ever has. Why main never answers is unknown.

## Root cause
Every path that keeps a browser's shells alive runs through the hidden main window's JavaScript. On a headless host nobody sees that window, yet it is the single point of failure. A reload does not need main at all: the relay label is stable per device (`relay_label(device_id)`), so the reloaded page is the same owner and can take its own shells back.

## Decision
**Park, don't rescue, when the same device replaces its session.**
- The relay is still destroyed and recreated as today, so it gets fresh listeners. That part is proven to work.
- Its PTYs are frozen with the existing `rescue_prepare`, but with `to = <the relay's own label>` instead of `main`.
- The new page takes them through a new relay-only command and adopts them with the existing pure helpers:
  - `planRescue` (`src/modules/spaces/lib/rescue.ts`) matches saved leaves by `ptyId` + `ptyInstance`;
  - `buildAttachHandoff` + `pty_attach`, `stampHandoffAttachments`, `queueHandoffReplay`, `pty_commit_handoff`.

**Rejected: keeping the relay window alive across a reload.**
- Tauri 2.12 removes a webview's JS listeners only on destroy, never on a page reload.
- The relay forwards unknown callback ids to the browser, and the page allocates event handler ids itself, so events duplicate.
- See `.trail/learnings/2026-11-28-a-browser-page-must-never-reuse-mahdy.md`.

## How this is tested: no restart of terax-remote until the very end
The agent doing this work runs inside a terminal of `terax-remote`. Restarting that service kills the agent's own process, and every other terminal on the host. So:
- **Never restart, stop, reload or signal `terax-remote` while working.** Never run `pkill terax` / `killall terax`; they match the production app too.
- Live checks during the phases run on a separate instance, **Terax Dev**.
  - `src-tauri/tauri.dev.conf.json` gives it the identifier `app.crynta.terax.dev`, so its settings, spaces, paired devices, webview data and log are its own: `~/.local/share/app.crynta.terax.dev/logs/`.
  - A debug build also keeps its control descriptor apart (`TERAX.md`).
  - Start it in the background on port 7690:
    ```sh
    xvfb-run -a pnpm dev:app -- -- --remote-serve --bind tailscale --port 7690
    ```
    Check once that the app arguments arrive. If they don't, build `pnpm tauri build --debug --no-bundle --config src-tauri/tauri.dev.conf.json` and run that binary under `xvfb-run -a` with the same flags.
  - Record its PID, and stop it only by that PID (or its process group).
  - It prints a pairing URL for `http://100.84.56.62:7690/monitor`. Give it to the user, who pairs a browser and runs the live checks there. The agent reads the dev log for the evidence.
- Automated tests (Rust and Vitest) are the gate for every step. A live check on Terax Dev is extra evidence, not a replacement.
- **One deploy, at the very end (step D):** build the release, install both binaries over the running ones, then hand the restart to the user. `install` replaces the files, so the running service is unaffected until it restarts.

## Phase A: a reload keeps its shells (about 1 h)

| # | Step | Min |
|---|---|---|
| A1 | Native parking: park, spare on destroy, take once, tests | 20 |
| A2 | Page boot adopts the parked set before it spawns shells | 20 |
| A3 | Ride-along diagnostics for main's rescue (no behaviour change) | 3 |
| A4 | Checks, docs, learning, commit | 7 |
| A5 | Live check on Terax Dev (port 7690), five reloads | 10 |

Phase A is the most valuable phase. Never leave A1 committed without A2: A1 alone changes nothing for users, because an unclaimed parked set falls back to today's behaviour (below), but a half-wired boot could.

### A1. Native parking (`src-tauri`, 20 min)
- `pty/mod.rs`: add `park_prepare(state, label, handoff) -> Vec<Frozen>`. It is `rescue_prepare(state, label, label, handoff)`, but it records the handoff in a new `parked: Mutex<HashMap<String /*label*/, (u64 /*handoff*/, Vec<Frozen>, Instant)>>` on `PtyState`, not in `rescues`.
- `spares_destroyed_window`: also return true for a `Detached` session whose handoff is the parked handoff for that label. The existing rule `to != label` would reap it.
- `pty/mod.rs`: add `take_parked(state, label) -> Option<(u64, Vec<Frozen>)>`. It removes and returns the set, so a set can be taken once only.
- `web_remote/app/sessions.rs::create_or_reuse`: when it replaces an old session of the same device, call `park` (new `RelayHost` method) instead of `retire`, then `close_relay` and open the new relay at once.
  - Unclaimed fallback: after `DISCONNECT_GRACE` the reaper takes any parked set that is still there, rolls it back to the label, and calls the existing `retire` path. That is today's behaviour, so there is no regression.
- New command `remote_take_parked` (relay-only, label = caller's webview label) → `{ handoffId: string, checkpoints }` or `null`. Register it in `lib.rs`, allow it in `web_remote/app/policy.rs`, and log `parked taken label=… n=…`.
- Tests:
  - parked PTYs survive the relay's destroy;
  - only the same label can take them;
  - a second take returns `None`;
  - the grace fallback rolls back;
  - `destroying_a_webview_closes_exactly_its_terminals` still passes.
  - `pty` tests are `#[cfg(all(test, unix))]`; run on Linux.

### A2. Page boot adopts first (`src`, 20 min)
- In a remote runtime (`isRemoteRuntime()`), before the boot restores this window's hosted spaces, call `remote_take_parked`.
- If it returns a set:
  - run `planRescue({ fromWindow: windowLabel, … })` against the saved spaces and states (`loadAll()`);
  - make one `pty_attach` with `buildAttachHandoff(handoffId, ids)`;
  - `queueHandoffReplay` each replay;
  - stamp the matched leaves (`stampHandoffAttachments`);
  - give the unmatched PTYs "Recovered terminal" tabs, as main's rescue does;
  - then `pty_commit_handoff`.
  - Only leaves that matched nothing spawn fresh shells.
- If anything throws, log `parked adopt failed …` and continue the normal boot. The PTYs are rolled back and dropped by the server's grace fallback, so the outcome is no worse than today.
- Put the matching and stamping in one pure function, `planParkedAdoption(...)`, with a unit test: two saved leaves plus one unsaved PTY give two stamped leaves and one orphan.
- Find the boot restore point with `trail ask "where a browser page restores the tabs of spaces it hosts at boot" --source`.
- Do not refactor main's rescue listener in Phase A; that is C3.

### A3. Ride-along diagnostics (3 min)
- In main's `SPACE_RESCUE_EVENT` listener: one `logInfo("rescue received …")` as the first statement.
- Add a step timing line after `pty_attach`, `adoptIncomingTabs`, and `pty_commit_handoff`.
- On Terax Dev, these lines tell Phase B why main never answers.

### A4. Checks, docs, learning (7 min)
- Rust:
  ```sh
  cd src-tauri && cargo clippy --all-targets --locked -- -D warnings && cargo test --locked
  ```
- Frontend:
  ```sh
  pnpm lint && pnpm check-types && pnpm test && pnpm size
  ```
- `docs/remote-serve.md`, section "What happens to /app's terminals when the page goes away": a reload now keeps its shells without main.
- `trail note`: park, don't rescue, for the same device, and why keeping the relay was rejected. Run `trail check`, then commit.

### A5. Live check on Terax Dev (10 min)
- Start Terax Dev on port 7690 (see "How this is tested"), and ask the user to pair a browser and open `/app`.
- With `ping localhost` and `top` in two panes, the user reloads five times.
- Each time:
  - the same shells come back within about 1 s, with scrollback intact;
  - there are no duplicate tabs;
  - the dev log has `parked taken`, with no `rescue failed` and no `dropped`.
- If the user is not available, report that the live check is pending and continue. The tests are the gate.

## Phase B: main answers, so App → Monitor and "Bring back" are seamless (about 1.5 h)
The long-absence rescue, the **App → Monitor switch** (`setLeaveToMonitorHandler` in `App.tsx`: the page hands its spaces to main) and "Bring back" all go through main, so main has to answer. B1 is the fix for App → Monitor; Phase A does not touch it.

| # | Step | Min |
|---|---|---|
| B1 | On Terax Dev, close the tab for more than 60 s to trigger a rescue, read the A3 lines in the dev log, and fix the cause | 30 |
| B2 | Handoff commands bypass the per-device rate budget | 15 |
| B3 | Per-phase timing for a live handoff, and find the slow step | 15 |
| B4 | "Bring back" failure toast with the reason and a Retry action | 15 |
| B5 | Checks, docs, learning, commit, live check on Terax Dev | 15 |

### B1. Why main never answers (30 min)
What the A3 lines show decides the fix:
- Also trigger an App → Monitor switch on Terax Dev and log main's side of a live handoff: the `SPACE_TABS_MOVED_EVENT` / incoming handoff listener entry, then attach and ack. Today the page rolls back after the ack timeout (13:54 lines).
- **No `rescue received`:** the event never reaches main. Check `emit_to("main", "spaces:rescue")` against how main registered its listener, and whether main's page is loaded at all under `--remote-serve` (its WebKitWebProcess is only 58 MB).
- **`received`, then a step that never finishes:** fix that step.
- **Nothing from main at all:** add a 60 s heartbeat on a headless host, `logInfo` with `document.visibilityState`. If the hidden webview is suspended or throttled, fix how `--remote-serve` creates main (for example a mapped but off-screen window under Xvfb), not the rescue code.
- Lock the fix with a test where possible. Otherwise the Terax Dev live check is the evidence; say so in the learning.
- If no browser is paired to Terax Dev, fix what the code shows and keep the A3 lines, so the first log after the final restart confirms it. Say which case applies.

### B2. Rate limit (15 min)
A booting `/app` sends about 110 invokes, and the limit is 120 per 10 s (`.trail/learnings/2026-11-29-a-booting-app-page-nearly-uses-mahdy.md`), so a reclaim right after boot gets 429s and waits through about 10 s of backoff.
- In `web_remote/app/audit.rs`, exempt `pty_attach`, `pty_commit_handoff`, `pty_handoff_ack` and `remote_take_parked` from the per-device budget, or give them their own budget. They are already authorized per label and per handoff.
- Keep the limit itself as it is. Add a test: a full budget does not refuse a handoff command.

### B3. Timing (15 min)
- One log line per live handoff: `handoff timing id=… prepare=…ms detach=…ms moved=…ms attach=…ms ack=…ms commit=…ms`, written by the side that commits.
- Run "Bring back" and the Monitor round trip on Terax Dev, then fix the slowest step if it is not a network round trip. Target: under 2 s end to end.

### B4. Failure UX (15 min)
"Bring back" makes one automatic attempt only, by design (`.trail/learnings/2026-11-30-a-browser-page-re-plans-its-mahdy.md`).
- On failure, the toast shows the reason (`did not answer` / `rolled back` / `refused`) and has a **Retry** action that calls `handleBringSpaceToWindow` again.
- Test: the toast carries Retry, and Retry sends a new request.

### B5. Checks and live check (15 min)
- Same checks as A4.
- Update `docs/remote-serve.md` if behaviour changed.
- `trail note` for the cause found in B1.
- On Terax Dev:
  - close the tab for more than 60 s and reopen;
  - **App → Monitor**: the monitor lists the same terminals still running, with no `handoff rollback` line. Then Monitor → App ("Open full app") brings them back;
  - "Bring back".
  - Each must finish in under 2 s, with no `rescue failed` or rollback lines.

## Phase C: long absence and cleanup (about 1 h)

| # | Step | Min |
|---|---|---|
| C1 | Flow control while parked | 10 |
| C2 | Headless: keep parked shells until the device returns | 25 |
| C3 | Shared `adoptFrozenTerminals` for main's rescue and the page boot | 15 |
| C4 | Checks, docs, learning, commit, live check on Terax Dev | 10 |

### C1. Flow control (10 min)
Check whether hub flow control blocks a PTY reader while no stream is attached. Test with `yes | head -c 50M` running during a 30 s park. If it stalls or loses output beyond the replay cap (`REPLAY_MAX_BYTES` = 4 MiB), let a parked PTY drain into its replay log only.

### C2. Headless long absence (25 min)
- On a headless host (`web_remote::is_headless()`), a closed tab parks instead of rescuing to a main nobody sees.
- The set stays until the same device returns, the device is revoked, or `SESSION_IDLE_TIMEOUT` (12 h) passes. Then the PTYs are closed.
- On a desktop with a window, keep today's rescue to main after `DISCONNECT_GRACE`, which B1 made reliable.
- Tests:
  - a parked set outlives the grace on a headless host;
  - a revoke closes it;
  - the TTL closes it.

### C3. Shared adoption (15 min)
- Move the body of main's `SPACE_RESCUE_EVENT` listener (`src/app/App.tsx`) and the Phase A boot adoption into one `adoptFrozenTerminals({ handoffId, fromWindow, checkpoints })`.
- Keep the failure undo (`abandonRescue`).
- No behaviour change: the existing rescue tests and the A2 test still pass.

### C4. Checks and live check (10 min)
- Same checks as A4.
- Update `docs/remote-serve.md`: on a headless host, a closed tab's shells wait for the device for up to 12 h.
- On Terax Dev (headless under Xvfb): close the tab, wait 2 minutes, and reopen. The same shells come back.

## Phase P: copied terminal text pastes as "P" (about 45 min)
The user selects text in an `/app` terminal, copies it, and the paste gives only `P`. It is not known yet how they copy and paste, or on which device; the cause depends on that.

### What is already known (do not re-derive)
- `/app` is plain HTTP, not a secure context, so `navigator.clipboard` is undefined there.
- **Paste** uses the browser's native `paste` event (`nativePaste`, `.trail/learnings/2026-11-29-a-browser-on-app-pastes-with-mahdy.md`). It sends `clipboardData` on as it is, so whatever is on the *browser's* clipboard is pasted.
- **Copy by key** (Ctrl+C with a selection, or Ctrl+Shift+C) goes through `GhosttyInputController` route `copy` → `onCopy` (`useGhosttyTerminalSession.ts`) → `writeTerminalClipboard` → `writeClipboardText` (`src/lib/clipboard.ts`).
  - In the browser, `isTauri()` is false: the runtime sets `__TAURI_INTERNALS__` but not `globalThis.isTauri`. So the copy uses `copyWithCommand`, a document capture `copy` listener plus `execCommand("copy")`.
  - **Failures are swallowed** (`.catch(() => {})`). A failed copy leaves the old clipboard, and the user sees no error.
- **Copy from the browser's menu** (right-click → Copy, or a phone's long-press → Copy) goes through `TerminalNativeSelection`. It exposes the canvas selection in the hidden input (`proxy.expose`) and answers the input's `copy` event with `getSelection()`. The input's placeholder is a single space (`TERMINAL_INPUT_PLACEHOLDER`), not `P`.
- The touch key bar has its own copy (`TerminalKeyBar.tsx`, `writeTerminalClipboard`).

### Steps
| # | Step | Min |
|---|---|---|
| P1 | Ask the user: device and browser; how they select (mouse drag, long-press); how they copy (Ctrl+C / Ctrl+Shift+C / right-click Copy / long-press Copy / key bar); where they paste (the same terminal, another app) | 5 |
| P2 | Reproduce on Terax Dev with that exact path; log what each copy path writes and what the `paste` event receives | 15 |
| P3 | Fix the cause in the shared code path; never swallow a failed copy | 15 |
| P4 | Tests, checks, commit | 10 |

### Suspects, in order
1. **The copy fails silently**, and `P` is whatever the browser's clipboard already held.
   - `execCommand("copy")` needs the gesture's user activation. Check that nothing awaits before it on the key and key-bar paths.
   - `onCopy` returns true and consumes the key even when the write failed.
   - Fix: show a toast "Copy failed" on failure, and keep Ctrl+C's SIGINT behaviour when there is no selection.
2. **The browser's menu copies the wrong DOM text.** On a long-press or right-click, the selection may not be exposed in the input when the menu's Copy runs. Then the native copy takes another DOM node's selected text (a pane label, a key bar button). Check `prepare()` on touch: it runs on `contextmenu` and on right-button `pointerdown` only.
3. **The wrong source is read at copy time.** For example, the block overlay's text instead of the grid selection (`BlockOverlay.tsx`).
4. **The `paste` event delivers more than one flavour, and the wrong one is used** (`handlePaste` reads `text/plain`). Check what `clipboardData.types` holds on the failing browser.

### Done
- With the user's exact path on Terax Dev, the copied text pastes back exactly: one line, several lines, and Unicode.
- A failed copy says so.
- A test locks the fixed path. For example, a failed `writeClipboardText` reaches a visible error, or `TerminalNativeSelection` answers a touch menu copy with the grid selection.

## Step D: the single deploy, at the end (15 min)
1. Stop Terax Dev by its recorded PID.
2. Make sure everything is committed and `trail check` is clean.
3. Build the release:
   ```sh
   pnpm build:cli && pnpm tauri build --no-bundle
   ```
4. Install both binaries over the running ones (safe while the service runs):
   ```sh
   install -m 755 src-tauri/target/release/terax src-tauri/target/release/terax-cli ~/.local/bin/
   ```
5. Write the final report **before** anything restarts:
   - what landed;
   - the test results;
   - which live checks passed on Terax Dev and which are pending;
   - the post-restart checklist below.
6. Hand the restart to the user. They run it themselves, or say yes to the agent scheduling it as its very last action with `systemd-run --user --on-active=30 systemctl --user restart terax-remote`, so the report is delivered first. Either way the restart ends every terminal on the host, the agent included.

**Post-restart checklist** (for the user, or a new agent session):
- **Reload:** five `/app` reloads bring back the same shells. `Terax.log` has `parked taken`, with no `dropped` or `rescue failed`.
- **Closed tab:** close the tab for more than 2 minutes, reopen, and the shells are back.
- **Moves:** App → Monitor, Monitor → App and "Bring back" each finish in under 2 s, with no `handoff rollback` lines.
- **Main:** the A3 lines show main answering a rescue (`rescue received` … `rescue adopted`).
- **Copy/paste:** text selected in an `/app` terminal and copied (the user's own way) pastes back exactly.

## Risks
- Two tabs of the same device: the second takes the parked set and the first was superseded. This matches today's "one session per device" rule.
- Memory: a parked PTY costs a shell plus up to 4 MiB of replay. That is far less than keeping a relay WebKit process (about 150 MB) alive.
- The restart in step D ends every terminal on the host, including the agent's own session. That is why it is the last action, and only with the user's yes.
- Terax Dev and the production app share the machine, so Terax Dev must use port 7690 and be stopped only by its own PID.
