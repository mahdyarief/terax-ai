// Worker activity folded from real agent entity snapshots. States without
// evidence (idle, starting) stay unknown: the panel never claims completion
// from anything but an explicit done/reviewed phase.
export const HISTORY_LIMIT = 5;

export type ActivityStatus =
  | "running"
  | "waiting"
  | "complete"
  | "failed"
  | "unknown";

export type ActivityRow = {
  tabId: number;
  leafId?: number;
  title: string;
  name: string;
  status: string;
  updatedAt?: number;
  silent?: string;
};

export type LeafActivity = {
  key: string;
  tabId: number;
  leafId: number;
  status: ActivityStatus;
  /** Latest accepted raw status string, shown in the UI. */
  raw: string;
  /** When the current status was first observed. */
  since: number;
  updatedAt?: number;
  /** Oldest first, bounded to HISTORY_LIMIT. */
  history: ActivityStatus[];
};

export type ActivityState = {
  spaceId: string;
  leaves: Record<string, LeafActivity>;
};

export type TabGroup = {
  tabId: number;
  title: string;
  leaves: { row: ActivityRow; activity?: LeafActivity }[];
};

export function activityStatus(status: string): ActivityStatus {
  switch (status) {
    case "working":
    case "spawning":
      return "running";
    case "needs-input":
    case "needs-approval":
    case "reviewing":
    case "needs-review":
    case "attention":
      return "waiting";
    case "done":
    case "finished":
      return "complete";
    case "error":
      return "failed";
    default:
      // `exited` and other bare states carry no evidence of failure, so they
      // stay unknown rather than claiming a false failure.
      return "unknown";
  }
}

/**
 * What to call a session. An agent without hooks stays `starting`: all that is
 * known is that it runs, and for Freebuff whether it still prints.
 */
export function sessionStatus(session: {
  state: string;
  quietSince?: number | null;
}): string {
  if (session.state !== "starting") return session.state;
  return session.quietSince != null ? "quiet" : "running";
}

function latest(a: number | undefined, b: number | undefined) {
  if (a == null) return b;
  if (b == null) return a;
  return Math.max(a, b);
}

/**
 * Fold one snapshot into the tracked state. Duplicate statuses are ignored,
 * an older timestamp than the one already seen is a stale replay and keeps
 * the previous entry. Leaves missing from `rows` stay while their tab is in
 * `liveTabs` (an inactive pane keeps its history) and drop otherwise, so a
 * closed tab, workspace switch or dropped remote snapshot clears them.
 */
export function foldActivity(
  prev: ActivityState | undefined,
  spaceId: string,
  rows: readonly ActivityRow[],
  liveTabs: ReadonlySet<number> | undefined,
  now: number = Date.now(),
): ActivityState {
  const base = prev && prev.spaceId === spaceId ? prev.leaves : {};
  const leaves: Record<string, LeafActivity> = {};
  if (liveTabs)
    for (const [key, leaf] of Object.entries(base))
      if (liveTabs.has(leaf.tabId)) leaves[key] = leaf;
  for (const row of rows) {
    if (row.leafId == null) continue;
    const key = `${row.tabId}:${row.leafId}`;
    const old = base[key] ?? leaves[key];
    const status = activityStatus(row.status);
    // A timestamp no newer than the accepted one is a stale replay: keep the
    // previous entry so an out-of-order snapshot never reaches the UI.
    if (
      old &&
      row.updatedAt != null &&
      old.updatedAt != null &&
      row.updatedAt <= old.updatedAt
    ) {
      leaves[key] = old;
      continue;
    }
    if (old && old.status === status) {
      leaves[key] = {
        ...old,
        raw: row.status,
        updatedAt: latest(old.updatedAt, row.updatedAt),
      };
      continue;
    }
    leaves[key] = {
      key,
      tabId: row.tabId,
      leafId: row.leafId,
      status,
      raw: row.status,
      since: row.updatedAt ?? now,
      updatedAt: row.updatedAt ?? old?.updatedAt,
      history: [...(old?.history ?? []), status].slice(-HISTORY_LIMIT),
    };
  }
  return { spaceId, leaves };
}

export function groupByTab(
  rows: readonly ActivityRow[],
  state: ActivityState | undefined,
): TabGroup[] {
  const groups = new Map<number, TabGroup>();
  for (const row of rows) {
    let group = groups.get(row.tabId);
    if (!group) {
      group = { tabId: row.tabId, title: row.title, leaves: [] };
      groups.set(row.tabId, group);
    }
    const activity =
      row.leafId == null ? undefined : state?.leaves[`${row.tabId}:${row.leafId}`];
    group.leaves.push(activity ? { row, activity } : { row });
  }
  return [...groups.values()];
}
