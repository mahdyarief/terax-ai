# Phase 2: a reload, a closed tab or a lost connection loses nothing in /app

**Status (2026-11-29):** Tasks 1-7 done. The live checks on aspirexc (Playwright, device "Playwright check") passed on `6894012`, after the fixes in `phase-2-fixes.md`; `abfde63` (session bootstrap retry) is built but not yet checked live. Phase 1 is done (see `plan.md`).

## Goal

The browser's `/app` session hosts spaces whose shells belong to its relay
window `remote-<device>` (a hidden webview on the host). Today every way the
page goes away without the Monitor switcher kills those shells:

| How the page goes | What happens today |
|---|---|
| F5 / reload | New session (Phase 1, `7243134`) supersedes the old one, `open_relay` destroys the old relay, `destroy_webview` kills its PTYs. Tabs come back from disk with new shells. |
| Tab or browser closed, laptop sleeps, network lost | Session expires after `DISCONNECT_GRACE` (60 s), `sweep_expired` closes the relay, PTYs killed. Next `/app` restores tabs from disk with new shells. |
| `/app` opened in a second tab of the same device | Same as reload (supersede). |
| Device loses the `app` grant or is revoked | `close_for_device` closes the relay, PTYs killed. |
| Listener stopped | `close_all`, PTYs killed. |

After Phase 2, in every row above, the running shells, their scrollback and
the tab layout move to the host's `main` window before the relay closes.
The monitor keeps listing them, and the next `/app` takes them back exactly
as the Monitor switcher already does.

## Design

**The relay never dies with shells in it.** Before the server closes a relay
it **rescues** it:

1. Rust freezes every live PTY the relay hosts: the handoff `prepare` + `detach`
   steps, from the relay label to `main`, under a handoff id the server
   mints.
2. Rust emits `spaces:rescue` to `main` with the relay label, the handoff id
   and the frozen checkpoints.
3. `main`'s frontend adopts the relay's spaces:
   - reads the registry and saved tab layouts from disk; the browser saves
     every 3 s and now also records each terminal leaf's PTY id;
   - matches leaves to the frozen PTYs by PTY id;
   - attaches them with the existing `pty_attach` and replay path, and
     commits;
   - makes itself host;
   - answers with `remote_rescue_done`.
4. The server waits for that answer, at most `RESCUE_TIMEOUT` (15 s), then
   closes the relay as before. Without an answer it rolls the PTYs back to
   the relay first, so a timeout is exactly today's behaviour (shells die),
   never worse.

**Getting the spaces back.** Spaces that leave a browser for `main` remember
where they came from (`SpaceMeta.returnTo = <relay label>`). That covers both
a rescue and the Monitor switcher. When that device opens `/app` again,
`planRemoteSpaces` reclaims every space whose `returnTo` is its own label, on
any host (headless or not), and clears the field. Labels are stable per
device (`relay_label`), so this survives restarts of the page.

Why `main` and not "keep the relay alive and reattach":
- A relay is only a bridge. The tab layout lives in the page that is gone.
- The relay also keeps the old page's event listeners, whose callback ids
  collide with a new page's (learning
  `2026-11-28-a-browser-page-must-never-reuse-mahdy.md`).
- `main` is always alive, already runs the attach-and-replay code, and the
  monitor already lists its tabs.

### Decisions (settled; do not re-ask)

- **Target is always `main`.** On a desktop host the rescued spaces appear
  on the desktop until the device comes back. That is fine: nothing is lost,
  and the user can also "Bring back".
- **PTYs with no matching leaf are not killed.** A shell opened less than
  3 s before the page died is not on disk yet. Each such shell becomes a new
  terminal tab ("Recovered terminal") in the first rescued space, or in
  `main`'s active space when none was rescued.
- **Stale disk ids must not claim the wrong shell.** PTY ids restart at 1
  in every process, so a leaf's saved id counts only when its saved
  `ptyInstance` equals this process's `pty_instance_id()`.
- **`remote_rescue_done` is Native.** Only `main` (a desktop window) may call
  it. A browser must never fake a rescue.
- **A timeout is never worse than today.** Roll back, then close.
- **No change to how a reload of a desktop window behaves.** Desktop reloads
  still reap with `pty_close_all` (main) and `reset_webview`. Phase 2 only
  touches relay windows.

## Tasks

The order is 1 → 2 → 3 → 4 → 5 → 6 → 7. Each task is one commit, test
first. Deploy after Task 5 and after Task 7.

### Task 1: Rust — freeze a relay's PTYs for `main`

Files: `src-tauri/src/modules/pty/handoff.rs`, `src-tauri/src/modules/pty/mod.rs`.

- [x] Give `PtyState` a process-unique `instance_id: u64`. Make it random at
  construction: use `hub::os_token()` or `rand`, whichever is already a
  dependency. **No new crates.**
- [x] Add command `pty_instance_id(state) -> String` (decimal). Register it in
  `lib.rs`. In `policy.rs` give it class `Read`, since the browser's
  persistence needs it too.
- [x] Add `pub(crate) fn rescue_prepare(state: &PtyState, from: &str, to: &str,
  handoff: HandoffId) -> Vec<Frozen>`:
  - picks every session whose `attachment().host() == from` and whose
    phase is `Attached`;
  - skips the others, and skips a PTY whose `prepare` fails;
  - calls `prepare` then `detach` per id (per id, so one bad PTY cannot
    strand the rest);
  - returns what was frozen.
- [x] Add `pub(crate) fn rescue_rollback(state, handoff, ids)`. It wraps
  `handoff_rollback` and ignores the replays.
- [x] Make the `Frozen` fields `pty_id`, `checkpoint`, `cols`, `rows` and
  `token` reachable as `pub(crate)`. Also add a `PtyHandoffCheckpoint`
  conversion helper. One already exists inline in `pty_prepare_handoff`, so
  extract it to `fn to_checkpoint_payload`.
- [x] Tests, in the existing `mod.rs` test module. It already has an
  `open(&state, id, label)` helper.
  - `rescue_freezes_only_the_relays_live_terminals`: label `remote-x` has
    PTYs 1 and 2, `main` has PTY 3. Rescue from `remote-x` to `main`
    returns 1 and 2, both `Detached`, and 3 is untouched.
  - `a_rescued_terminal_survives_its_relay_closing`: after
    `rescue_prepare`, `state.destroy_webview("remote-x")` must not kill
    PTYs 1 and 2. `cleanup_webview` spares only `Preparing`; `Detached` is
    reaped today. Make cleanup also spare `Detached` sessions whose
    `handoff_to()` is a different label. Then `handoff_attach` to `main`
    succeeds.
  - `a_rolled_back_rescue_returns_the_terminals_to_the_relay`.

### Task 2: Rust — the server rescues before it closes a relay

Files: `src-tauri/src/modules/web_remote/app/sessions.rs`,
`src-tauri/src/modules/web_remote/mod.rs` (state), `src-tauri/src/lib.rs`
(command registration), `src-tauri/src/modules/web_remote/app/policy.rs`.

- [x] Add to the `RelayHost` trait:
  `fn rescue_relay<'a>(&'a self, label: &'a str) -> Pin<Box<dyn Future<Output = ()> + Send + 'a>>`.
  - Fake hosts in tests record the call and return at once. There are fake
    hosts in `sessions.rs`, `callbacks.rs`, `invoke.rs` and `schemes.rs`
    (grep `fn close_relay(&self, _label`).
- [x] Implement it for `AppRelayHost`:
  - If there is no `main` window (`get_webview_window("main")`), return.
  - Mint a handoff id (`now_ms * 1000 + seq`, the same shape as the
    frontend's `nextHandoffId`) and call `pty::rescue_prepare(label, "main")`.
  - Register a waiter in a new `RescueWaiters`:
    `Mutex<HashMap<u64, oneshot::Sender<Result<(), String>>>>`. Put it in
    `WebRemoteState`, or a separate managed state if that is simpler.
  - `emit_to("main", "spaces:rescue", {fromWindow: label, handoffId, checkpoints})`.
    Send `checkpoints` even when empty, because `main` must still move the
    relay's spaces.
  - Await the waiter with `RESCUE_TIMEOUT` = 15 s. On timeout or `Err`,
    call `rescue_rollback` with the frozen ids and log a `warn` with the
    label and ids. Always remove the waiter.
- [x] Add command `remote_rescue_done(state, handoff_id: String, error: Option<String>)`.
  It completes the waiter, and an unknown id is ignored. In `policy.rs` make
  it `Native`, and add it to the test that lists commands a browser can
  never call.
- [x] Call the rescue before every close in `SessionManager`. Never hold a
  lock across an `.await`.
  - `create_or_reuse` (supersede): `self.host.rescue_relay(&label).await`
    before `self.host.close_relay(&label)`. The new page's
    `/api/app/session` therefore waits for the rescue (usually under 2 s).
    That is intended, so the new page boots with the spaces already in
    `main`.
  - `sweep_expired`: keep it synchronous, but make it return the expired
    labels instead of closing them. Add `async fn retire(&self, label)` that
    rescues and then closes. `spawn_reaper` awaits `retire` for each label.
  - `close_for_device` and `close_all`: same split. They are called from
    sync code (`mod.rs:337`, `mod.rs:353`, listener stop), so spawn
    `retire` on `tauri::async_runtime`.
- [x] Tests, with the fake host recording `rescue:<label>` and
  `close:<label>`:
  - `a_superseded_session_is_rescued_before_its_relay_closes`: the order is
    rescue, then close, then open.
  - `an_expired_session_is_rescued_before_its_relay_closes`.
  - `a_revoked_device_is_rescued_before_its_relay_closes`.
  - `rescue_done_completes_the_waiter_and_unknown_ids_are_ignored`: a unit
    test on `RescueWaiters`.
  - The policy test for `remote_rescue_done`.

### Task 3: TS — saved layouts know which shell each leaf had

Files: `src/modules/spaces/lib/serialize.ts`,
`src/modules/spaces/lib/useSpacePersistence.ts`,
`src/modules/terminal/lib/terminalSessionApi.ts` (for `ptyIdForLeaf`, already
exported), and a new `src/modules/terminal/lib/ptyInstance.ts`.

- [x] Add `ptyInstance.ts` with `getPtyInstanceId(): Promise<string>`. It
  calls `pty_instance_id` once and caches the result.
- [x] Extend `SerializedNode` leaves with optional `ptyId?: number` and
  `ptyInstance?: string`.
- [x] Change `serializeTabs(tabs, opts?: { ptyIdForLeaf?, ptyInstance? })`.
  It writes both fields only when both options are given and the leaf has a
  PTY.
  - `serializeTabsForHandoff` must **not** write them. Handoffs carry
    `leafPtyIds` separately, and a stale id there would break
    `stampHandoffAttachments`.
- [x] Make sure `hydrateNode` **ignores** `ptyId` and `ptyInstance`, so a
  normal restore still spawns fresh shells.
- [x] `useSpacePersistence`:
  - passes `ptyIdForLeaf` and the cached instance id;
  - also schedules a flush on `subscribePtyChanges`, since a PTY opening
    does not change `tabs`;
  - in the remote runtime only (`isRemoteRuntime()`), flushes on `pagehide`
    and on `visibilitychange` to `hidden` (best effort, no await), and uses
    a 1 s debounce instead of 3 s.
- [x] Tests in `serialize.test.ts`:
  - the leaf ids are written for persistence only when asked;
  - they are never written for handoff;
  - hydrate ignores them;
  - a split tab keeps one id per leaf.

### Task 4: TS — `main` adopts a rescued relay

Files: `src/modules/spaces/lib/rescue.ts` (new, pure), `src/app/App.tsx`,
`src/modules/spaces/lib/crossWindowSync.ts` (event name constant).

- [x] Add `SPACE_RESCUE_EVENT = "spaces:rescue"` and its payload type
  `{ fromWindow: string; handoffId: string; checkpoints: PtyHandoffCheckpoint[] }`.
- [x] Add a pure function `planRescue({ spaces, states, fromWindow, checkpoints, ptyInstance })`.
  - Returns:
    `{ perSpace: Array<{ spaceId; tabs: SerializedTab[]; leafPtyIds: Array<number|null> }>; orphanPtyIds: number[] }`.
  - Spaces are those whose `hostWindowLabel === fromWindow`.
  - A leaf maps to a PTY only if `ptyInstance` matches and the id is among
    `checkpoints`. Each PTY maps to at most one leaf, and the first wins.
  - `leafPtyIds` is in the same leaf order that `stampHandoffAttachments`
    walks.
  - Tests:
    - all matched;
    - a stale instance maps nothing;
    - an id claimed twice;
    - orphans;
    - a relay with spaces but no PTYs;
    - PTYs but no spaces (all orphans).
- [x] Refactor the attach half of the `SPACE_TABS_MOVED_EVENT` handler in
  `App.tsx` into
  `adoptTabs({ spaceId, handoffId, tabs, leafPtyIds, checkpoints }) -> Promise<PtyReplayPayload[]>`.
  - This half is: `applyHostChanged` locally, `adoptWorkspaceEnv`,
    `pty_attach`, `queueHandoffReplay`, `stampHandoffAttachments` +
    `hydrateTabs({keepPty:true})`, `attachTabsForSpace`.
  - The live handoff path keeps its ACK, correction and `releaseHandoff`
    behaviour unchanged.
  - Call `pty_attach` once per rescue with all matched PTY ids, then split
    the replays by space. One handoff id must not be attached twice.
- [x] Add a listener for `SPACE_RESCUE_EVENT`, only in `main`
  (`windowLabel === "main"`):
  1. Load the registry and states from disk with `loadAll()`, then run
     `planRescue`.
  2. `pty_attach(handoffId, allMatchedAndOrphanIds)`, then
     `queueHandoffReplay` for each replay.
  3. For each space: `stampHandoffAttachments`, then `hydrateTabs` with
     `keepPty`, then `attachTabsForSpace`.
  4. Orphans become extra terminal tabs. Each is a `freshTerminalTab` whose
     leaf has `ptyAttachment` built from the checkpoint, titled "Recovered
     terminal", in the first rescued space or else `main`'s active space.
  5. Commit with `pty_commit_handoff(handoffId, leases from replays)`. Here
     `main` commits, because the source is gone.
  6. For each space, call `assignSpaceToWindow(spaceId, "main", HOST_CHANGED_REASONS.rescue)`
     with the new reason `"rescue"`, and set `returnTo: fromWindow` (Task 5).
  7. `invoke("remote_rescue_done", { handoffId })`. On any error, call
     `invoke("remote_rescue_done", { handoffId, error })` and do not commit.
     The server rolls back.
  - Do not focus or activate anything: `main` may be hidden or headless.
- [x] A test on whatever can be made pure. The listener itself is checked
  live in Task 7.

### Task 5: TS — spaces go back to the device they came from

Files: `src/modules/spaces/lib/useSpaces.ts` (SpaceMeta),
`src/modules/spaces/lib/remoteSpaces.ts`, `src/app/App.tsx` (leave handler
and plan effect).

- [x] Add optional `returnTo?: string` to `SpaceMeta`. Old registries keep
  loading.
- [x] The Monitor leave handler (Phase 1) and the rescue (Task 4) set
  `returnTo` to the browser's label when they give a space to `main`.
- [x] `planRemoteSpaces`:
  - reclaims every space with `returnTo === windowLabel` first, whatever
    `headless` is;
  - on a headless host, also reclaims `main`'s other spaces, as today;
  - when nothing is reclaimed, creates a space, as today.
- [x] Clear `returnTo` when the space arrives in the browser, in the
  `SPACE_TABS_MOVED_EVENT` handler, when this window is the target.
- [x] Tests in `remoteSpaces.test.ts`:
  - on a desktop host, a space returning to this device is reclaimed, and
    other `main` spaces are not;
  - a space returning to another device is left alone;
  - on a headless host, the result is `returnTo` spaces plus `main`'s
    spaces, without duplicates.

### Task 6: docs and plan

- [x] `docs/remote-serve.md`: what happens to `/app` terminals when the page
  goes away (they move to the host's main window; the monitor lists them;
  `/app` takes them back).
- [x] Tick the tasks here, update the Status lines here and in `plan.md`.
- [x] Learning, via `trail note`. Write one at least for the
  `cleanup_webview` / `Detached` change (Task 1) and for "the server
  rescues, `main` commits".

### Task 7: live checks on aspirexc

Deploy (see the agent prompt). **Tell the user before each restart.**

For each scenario:
- Before: record the shell PIDs
  (`pgrep -P $(pgrep -u dy -x terax | head -1) -a | grep bash`).
- After: compare them, count the `/app` tabs, count the `/monitor` tabs, and
  check `Terax.log` for `rescue`, `rollback` and `pty closed`.

- [x] **Reload.** F5 on `/app`: same PIDs, same tab count, scrollback
  replayed. *Observed: 3 then 4 tabs, same PIDs, `rescue adopted matched=N
  orphans=0` every time.*
- [x] **Closed tab.** Close the `/app` tab, wait 75 s (grace plus reaper
  tick). `/monitor` lists the tabs and the PIDs are alive. Open `/app`: same
  PIDs and tabs. *Observed on `eca4d6e`: the reaper rescued 64 s after the
  close, the monitor listed 3, the reopened /app had the same 3 PIDs.*
- [x] **Second tab.** Open `/app` in a second tab. The first shows "opened
  in another tab", the second has the same PIDs. *Observed: notice shown,
  same PIDs.*
- [x] **New shell just before leaving.** Open a new terminal tab, reload
  within 1 s. That shell either sits in its tab or shows up as "Recovered
  terminal"; it is never killed. *Observed: the new shell (PTY 4) stayed in
  its tab with its PID. The reload itself hung once on a rate-limited session
  bootstrap, fixed in `abfde63`.*
- [x] **Monitor round trip** (regression of Phase 1): three trips, same
  PIDs, no duplicates. *Observed on `6894012`: only main publishes 3 tabs
  after each trip (before the rate-limit fix the departed page's 3 stayed
  listed for a minute).*
- [x] **Timeout path.** This is covered by the Rust tests only. Do not break
  `main` on the live host to force it.
- Do **not** test revoke on the real devices. The Rust test covers it.

## Risks and watch-outs

- **The `cleanup_webview` change (Task 1) is the dangerous one.** It must
  only spare PTYs detached *for another window*. A desktop window's own
  close must still kill its terminals. Re-run the existing tests
  `destroying_a_webview_closes_exactly_its_terminals` and the hub
  `removing_a_webview_forgets_its_ptys_and_streams`.
- **Holding the `sessions` mutex across `rescue_relay().await` would
  deadlock** the invoke path. Collect labels, drop guards, then await.
- **`create_or_reuse` now waits up to 15 s on a supersede.** The browser
  shows its loading screen meanwhile, which is acceptable. Do not raise the
  timeout.
- **Two rescues for the same label at once** (supersede racing the reaper).
  The second `rescue_prepare` finds nothing `Attached` and emits an empty
  rescue, which `main` must handle as a no-op.
- **The hub's stream binding.** `pty_attach` already sends
  `Command::RebindEntry` to the new label, so reuse `pty_attach` rather than
  calling `handoff_attach` directly from the rescue listener.
- **`main` adopts spaces it does not show.** On a headless host nobody sees
  `main`, which is fine. On a desktop host they appear as background spaces
  in the switcher; do not steal focus.
