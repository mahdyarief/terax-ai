import type { AgentEntity_Serialize, Tab_Serialize } from "@/core/commands";
import { displayAgent } from "@/features/agents";
import {
  foldActivity,
  groupByTab,
  type ActivityState,
} from "@/features/agents/monitor/activity";
import { panes, type RemoteTab } from "@/web/tabs";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";

type Row = {
  tabId: number;
  leafId?: number;
  title: string;
  name: string;
  status: string;
  updatedAt?: number;
};

export function formatElapsed(
  updatedAt: number,
  now: number = Date.now(),
): string {
  const seconds = Math.max(0, Math.floor((now - updatedAt) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function workspaceAgents(
  spaceId: string,
  tabs: readonly Tab_Serialize[],
  entities: Record<string, AgentEntity_Serialize> | undefined,
  remoteTabs: readonly RemoteTab[] | undefined,
): Row[] {
  const titles = new Map(
    tabs
      .filter((t) => t.kind === "terminal" && !t.private)
      .map((t) => [t.id, t.title]),
  );
  const rows: Row[] = [];
  // Shortcut: keyed by tab+active leaf; remote tabs that expose no pane cannot
  // be matched to a leaf and stay as their own row.
  const seen = new Set<string>();
  for (const { tabId, leafId, session, managed, activity } of Object.values(
    entities ?? {},
  )) {
    if (tabId == null || leafId == null || (!session && !managed && !activity))
      continue;
    const title = titles.get(tabId);
    if (title === undefined) continue;
    const status = managed?.pendingReview
      ? "needs-review"
      : (managed?.phase ?? session?.state ?? activity);
    if (!status) continue;
    const key = `${tabId}:${leafId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const updatedAt = session?.updatedAt ?? session?.stateSince;
    const row: Row = {
      tabId,
      leafId,
      title,
      name: displayAgent(session?.agent ?? ""),
      status,
    };
    if (typeof updatedAt === "number" && updatedAt > 0) row.updatedAt = updatedAt;
    rows.push(row);
  }
  for (const tab of remoteTabs ?? []) {
    const title = titles.get(tab.id);
    if (
      tab.spaceId !== spaceId ||
      tab.kind !== "terminal" ||
      !tab.agent ||
      title === undefined
    )
      continue;
    const leafId = panes(tab).find((pane) => pane.active)?.leafId;
    const key = leafId == null ? null : `${tab.id}:${leafId}`;
    if (key !== null && seen.has(key)) continue;
    const row: Row = {
      tabId: tab.id,
      title,
      name: displayAgent(tab.agent.kind ?? ""),
      status: tab.agent.state,
    };
    if (leafId != null) {
      row.leafId = leafId;
      seen.add(`${tab.id}:${leafId}`);
    }
    rows.push(row);
  }
  return rows;
}

export default function WorkspaceAgents(props: {
  spaceId: string;
  name: string;
  tabs: readonly Tab_Serialize[];
  entities?: Record<string, AgentEntity_Serialize>;
  remoteTabs?: readonly RemoteTab[];
  open(tabId: number, leafId?: number): void;
}) {
  const rows = createMemo(() =>
    workspaceAgents(
      props.spaceId,
      props.tabs,
      props.entities,
      props.remoteTabs,
    ),
  );
  const [activity, setActivity] = createSignal<ActivityState>();
  createEffect(
    () => ({
      spaceId: props.spaceId,
      rows: rows(),
      liveTabs: new Set(
        props.tabs
          .filter((t) => t.kind === "terminal" && !t.private)
          .map((t) => t.id),
      ),
    }),
    (snapshot) => {
      setActivity((prev) =>
        foldActivity(
          prev,
          snapshot.spaceId,
          snapshot.rows,
          snapshot.liveTabs,
        ),
      );
    },
  );
  const groups = createMemo(() => groupByTab(rows(), activity()));
  return (
    <section
      aria-label="Workspace agents"
      class="h-full overflow-y-auto text-xs"
    >
      <h2 class="flex h-9 items-center gap-2 border-b border-koma-border px-2">
        Agents <span class="truncate text-koma-dim">{props.name}</span>
      </h2>
      <For
        each={groups()}
        fallback={
          <p class="p-3 text-koma-dim">No agents detected in this space.</p>
        }
      >
        {(group) => (
          <div>
            <h3 class="truncate border-b border-koma-border bg-koma-hover px-2 py-1 text-[11px] text-koma-dim">
              {group.title}
            </h3>
            <For each={group.leaves}>
              {({ row, activity }) => {
                // Prefer the folded, stale-replay-rejected status when we have
                // one; fall back to the live row for untracked leaves.
                const shownStatus = activity?.raw ?? row.status;
                return (
                <button
                  type="button"
                  class="flex w-full flex-col gap-1 border-b border-koma-border p-2 pl-4 text-left hover:bg-koma-hover"
                  onClick={() => props.open(row.tabId, row.leafId)}
                >
                  <span class="w-full truncate">{row.name}</span>
                  <span class="flex w-full items-center gap-2 text-[11px]">
                    <span
                      class={
                        /attention|needs-|error/.test(shownStatus)
                          ? "text-amber-600 dark:text-amber-400"
                          : "text-koma-accent"
                      }
                      aria-label={
                        activity && activity.history.length > 1
                          ? `${shownStatus}, history ${activity.history.join(", ")}`
                          : undefined
                      }
                    >
                      {shownStatus.replaceAll("-", " ")}
                    </span>
                    <Show when={activity && activity.history.length > 1}>
                      <span
                        class="truncate text-koma-dim"
                        aria-label="Status history"
                      >
                        {activity!.history
                          .slice(0, -1)
                          .map((s) => s.replaceAll("-", " "))
                          .join(" → ")}
                      </span>
                    </Show>
                  </span>
                </button>
                );
              }}
            </For>
          </div>
        )}
      </For>
    </section>
  );
}
