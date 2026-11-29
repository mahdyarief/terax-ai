# /app and /monitor stay in sync, and /app loses nothing

**Status (2026-11-29):** Phase 1 done and checked on aspirexc: three trips
from /app to /monitor and back kept the same shell PIDs, with no duplicate
tabs and no rollbacks. The live checks turned up four bugs on the way, all
fixed:

- The handoff source listened for the ACK only after it told the target, so
  the first Monitor click always timed out.
- A window that boots with no space kept its starting tab.
- A rolled-back target kept the space as its own.
- A reloaded page reused its old session, whose relay still had the old
  page's listeners, so events ran twice and then three times.

One shell was closed in the second trip by an ordinary `pty_close`, from an
unknown source; it did not happen again in the third. Phase 2 Tasks 1-6 are
and its live checks are done (see `phase-2.md` and `phase-2-fixes.md`); its
design replaces the sketch below. A reload, a closed tab, a second tab and
the Monitor switcher all keep the same shells.

## Problem

On a headless host the browser's `/app` session takes `main`'s spaces, so its
terminals belong to the session's relay window (`remote-<device>`).

- `/monitor` lists only tabs published by desktop windows. The browser is not
  allowed to publish (`remote_publish_tabs` is Native, and the frontend skips
  publishing in the remote runtime). So while `/app` holds the spaces, the
  monitor is empty.
- When the page leaves (the Monitor switcher, a reload, a closed tab), the
  terminals stay in the relay. Nothing brings them back. After the 60 s grace,
  or when a new page from the same device supersedes the session, the relay
  closes and its shells are killed. The next `/app` page restores the tabs
  from disk with new shells.
- `main` cannot pull a space back from a browser either: the reclaim listener
  answers only in `main` and in space windows, never in `remote-*`.

## Phase 1: switching and live sync

1. **The browser publishes its tabs.** `remote_publish_tabs` becomes Control,
   so it needs the `app` grant. The registry keys entries by the caller's
   label, so a session can publish only its own window. The frontend publishes
   in the remote runtime too. The monitor then lists `/app`'s tabs live, and
   can type into them and open or close them.
2. **Any host answers a reclaim.** The reclaim listener answers when this
   window hosts the space in the registry, not only in `main` and space
   windows. After the move, only a space window closes itself; `main` and
   browser windows stay.
3. **The Monitor switcher hands the spaces home first.** Clicking Monitor
   moves every space this browser hosts to `main` with the usual handoff
   (live shells, scrollback replayed), then opens `/monitor`. Tabs that cannot
   move (private terminals, AI diffs, unsaved editors) keep the browser on
   `/app` with the same "Save or close N tab(s) first" message.
   "Open full app" on the monitor already reclaims them back from `main`.

## Phase 2: a reload, closed tab or lost connection loses nothing

1. Space persistence stores each terminal leaf's PTY id.
2. A new command adopts live PTYs that a page left behind. It runs the
   handoff steps in Rust (prepare, detach, attach, commit) and returns the
   replays. Two callers may use it:
   - the same window label (a reloaded page takes back its own shells);
   - `main` (it rescues the shells of a relay that is about to close).
3. A restored terminal tab with a stored PTY id adopts that PTY when it is
   alive, and spawns a new shell otherwise.
4. Before a relay closes (grace expiry, or a session superseded by the same
   device), the server asks `main` to adopt that window's spaces and waits for
   it, or gives up after a timeout. Only then does it close the relay.
