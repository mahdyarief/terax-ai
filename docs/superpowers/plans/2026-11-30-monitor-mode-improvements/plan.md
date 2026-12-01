# Monitor mode: safe close, attention, stable selection, complete sidebar

## Context
`/monitor` (`src/web/RemoteApp.tsx`) is the light, phone-first view of every window's terminals. A review on 2026-11-30 regrouped its sidebar by space (uncommitted at the time of writing: `tabPayload.ts`, `src/web/tabs.ts`, `RemoteApp.tsx`, `web_remote/tabs.rs`, test literals in `server.rs`, `src/web/RemoteApp.test.ts`). This plan covers everything else the review found. Total about 3 h.

**Scope cut on 2026-11-30:** dy will follow upstream's React-to-Solid migration (`../2026-11-30-follow-upstream-solid-migration/plan.md`), so the monitor's React markup will be rewritten. M5 and M7 are dropped (see their sections). In every other step, put the behaviour in pure functions with tests (they survive the port) and keep the JSX thin.

## Before starting
- **Wait for the reload plan** (`../2026-11-30-web-app-reload-keeps-terminals/`): its agent edits `web_remote/server.rs`, `tabs.rs` and `App.tsx` too. Start after it has committed, or the two diffs mix.
- **The grouping change must be committed first** (`feat(web-remote): the monitor groups tabs by space`). Every step below builds on `groupBySpace`.
- The rules of the reload plan's `agent-prompt.md` apply unchanged: never restart or signal `terax-remote` while working, live checks on Terax Dev (port 7690), one deploy at the end, `trail check` before each commit, no push unless asked.

## Facts already established (do not re-derive)
- Tab ids are **per window**: `nextIdRef = useRef(3)` in `src/modules/tabs/lib/useTabs.ts`. Main and every `/app` relay count from 3.
- `POST /api/tabs` `{action:"close", tabId}` finds the tab with `TabRegistry::tab(tab_id)` (`web_remote/tabs.rs`), which returns the **first window** that has that id. With main and one `/app` page both hosting tabs, × on the monitor can close a tab in the wrong window.
- The monitor selects a tab by `` `${tab.window}:${tab.id}` `` (`selectedKey`). A space that changes window (App → Monitor, Bring back, rescue) gets a new window and possibly new ids, so the selection falls back to the first terminal.
- Only terminal tabs with at least one pane are listed, and spaces are known only through their tabs. A space with no terminal is invisible, so the monitor cannot open one there.
- `useTabsSnapshot` returns `status` (`connecting | live | reconnecting`); the page shows it only in empty states.
- `actionError` is cleared only by the next action.
- `/monitor` over the Tailscale address is plain HTTP, **not a secure context**: the `Notification` API and service workers are unavailable there. They work only with HTTPS on (Settings → Remote, `tailscale serve`).
- Agent state per tab is already published (`agent.state`: `working | attention | finished | idle`).

## Steps
Each step is one commit with its test. Order is by risk to the user.

| # | Step | Min |
|---|---|---|
| M1 | Close targets the right window | 30 |
| M2 | Confirm before closing a busy tab | 25 |
| M3 | Selection survives a space changing window, and a reload | 35 |
| M4 | Attention: waiting agents are impossible to miss | 45 |
| ~~M5~~ | ~~Spaces without a terminal are listed~~ (dropped) | 0 |
| M6 | Connection status and dismissible errors | 20 |
| ~~M7~~ | ~~Pane picker says what each pane is~~ (dropped) | 0 |
| M8 | Filter | 15 |
| M9 | Docs, checks, live check | 25 |

### M1: close targets the right window (bug)
- `TabAction` close carries the window: `{action:"close", window, tabId}` (`src/web/api.ts`, `TabActionRequest::Close` in `server.rs`).
- Native looks the tab up in **that window's** list (`TabRegistry::tab_in(window, tab_id)`); an unknown window or tab is 404. Remove `tab(tab_id)` if nothing else calls it (`trail callers`).
- Test (Rust, in `server.rs` tests beside the existing close test): two windows publish a tab with the same id; closing window B's tab emits to B, never to A.

### M2: confirm before closing a busy tab
- A tab is busy when `agent.state` is `working` or `attention`. × on a busy tab turns that row into "Close? · Close · Cancel" inline (no modal: a modal on a phone hides the list). An idle tab closes at once, as today.
- Enlarge ×'s touch target to the row height on touch layouts (it already has `data-remote-touch-target`).
- Test: static render of a busy row in confirm state shows both buttons; a pure `needsCloseConfirm(tab)` covers the states.
- Known limit: a busy shell with no agent (a build, `ping`) is not detected. Publishing a per-PTY "running" flag is possible later (`ptyActivity` exists in the app) but it changes every 250 ms publish; do it only if the user asks.

### M3: stable selection
- Select by `` `${spaceId}:${tab.id}` `` when the tab has a `spaceId`, else the old key. Pure helper `tabKey(tab)`, used for selection, `leafByTab` and React keys (React keys keep the window too, since two windows can briefly list one space during a handoff).
- When the selected key is gone but its space is still listed, select that space's first tab, not the global first.
- Persist the selected key in `localStorage` (try/catch, per-viewer convenience) so a reload returns to it.
- Test: `pickCurrent(terminals, selectedKey)` keeps the tab when only `window` changed; falls back inside the same space.

### M4: attention
- Pure `attentionCount(tabs)`: tabs with `agent.state === "attention"`.
- Sidebar: a group with a waiting agent shows an amber dot beside its name; groups with waiting agents sort first, then by name.
- Header: when another tab is waiting, a small amber pill "N waiting" that selects the first waiting tab.
- `document.title` becomes `(N) Terax` while N > 0, so a background browser tab shows it.
- **System notification only in a secure context** (`window.isSecureContext && "Notification" in window`): a "Notify me" toggle in the drawer asks permission; a tab entering `attention` while the page is hidden fires one notification (tag = tab key, so repeats replace). Over plain HTTP the toggle is not rendered and a one-line hint says "Turn on HTTPS in Settings → Remote for notifications".
- Test: `attentionCount`, group ordering, and `newlyWaiting(prev, next)` (fires once per transition, not per snapshot).

### M5: spaces without a terminal (DROPPED, do not implement)
Dropped: it extends the frontend's tab publishing (`publishTabs.ts`), and upstream 0.10 moves tabs and spaces into a Rust state core the server can read directly, so this code would be thrown away. Redo it after the migration. The notes below are kept for then.

- Publish spaces beside tabs: `remote_publish_tabs` takes `spaces: Vec<RemoteSpace>` (`id`, `name`, `workspace`), default empty for older pages; `TabSnapshot` gains `spaces: [{window, space}]`. `buildRemoteTabs` stays; add `buildRemoteSpaces` from `useSpaces` filtered to the spaces this window hosts (`hostWindowLabel`).
- `groupBySpace(tabs, spaces)` adds an empty group per listed space; an empty group shows "No terminals" and the + button.
- `window_for_space` must also answer from the spaces list, or + on an empty space is 404.
- Tests: Rust `publish` keeps spaces per window and drops them with the window; TS empty group; the policy test in `app/policy.rs` still classifies the command.
- Risk: every tab duplication so far came from two windows believing they own a space. Publish a space only from the window whose label equals its `hostWindowLabel` (main for unset).

### M6: status and errors
- Header: a 6 px dot, green `live`, amber pulsing `reconnecting`/`connecting`, with `aria-label`. While not live, the terminal area keeps its last content (no change) and the Type button is disabled.
- `actionError` gets a × and clears itself after 6 s.

### M7: pane picker (DROPPED, do not implement)
Dropped: small value, and pure markup that the migration rewrites.

- Publish `cwd` per pane only if the app already tracks it per leaf (check `terminalSessionApi` / `ptyActivity` with `trail ask` first). If it does, the pill shows the short cwd; if not, keep "pane N" and mark the active pane with a dot. Do not add tracking for this.

### M8: filter
- Above the list when there are more than 8 tabs: one input filtering by tab title, space name and cwd (case-insensitive substring). Empty result says "No match". Pure `filterGroups(groups, query)` with a test.

### M9: finish
- `docs/remote-serve.md`, "Using the browser views": the monitor groups by space, confirms closing a busy tab, shows waiting agents, and notifies only over HTTPS.
- Checks: `pnpm lint && pnpm check-types && pnpm test && pnpm size`; `cd src-tauri && cargo clippy --all-targets --locked -- -D warnings && cargo test --locked`.
- Live check on Terax Dev, on a phone-width viewport and a desktop one: two spaces with the same tab id in main and in `/app`, close one from the monitor (M1); close a tab with a running agent (M2); App → Monitor keeps the selected tab (M3); an agent asking for input raises the pill and the title (M4); stop Terax Dev and see the dot turn amber (M6).
- `trail note`: tab ids are per window, so every monitor action must name the window.

## Not in this plan
- Space colour/avatar and desktop space order in the sidebar.
- A "running" flag for shells without an agent (see M2).
- Push notifications with the page closed (needs a service worker and a push service).

## Done means
- × never closes a tab in another window, and asks first when an agent is active.
- After App → Monitor, Bring back or a reload, the monitor still shows the tab that was selected.
- A waiting agent is visible in the list, the header and the browser tab title; over HTTPS it also notifies.
- The header shows the connection state; errors can be dismissed.
