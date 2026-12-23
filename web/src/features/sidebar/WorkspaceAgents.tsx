import {
  type AgentEntity_Serialize,
  commands,
  type Tab_Serialize,
} from "@/core/commands";
import { errorMessage } from "@/core/errorMessage";
import { AGENT_LAUNCHERS, displayAgent } from "@/features/agents";
import {
  type ActivityState,
  foldActivity,
  groupByTab,
  sessionStatus,
} from "@/features/agents/monitor/activity";
import { Button } from "@/ui/button";
import type { RemoteTab } from "@/web/tabs";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";

type Row = {
  tabId: number;
  leafId?: number;
  title: string;
  name: string;
  status: string;
  /** When its last output came, while it is quiet. */
  quietSince?: number;
  updatedAt?: number;
  /** The agent's id while none of its hooks reported: only that it runs is known. */
  silent?: string;
  /** The live coordinator's worker, drawn indented under it. */
  child?: boolean;
  role?: "coordinator" | "worker";
};

export type WorkersBoard = {
  coordinator?: {
    tabId?: number;
    name?: string;
    state?: string;
    provider?: string;
  };
  children: readonly {
    tabId?: number;
    tabName?: string;
    title?: string;
    provider?: string;
    status?: string;
  }[];
};

/** Coordinator first, then its workers indented, then every other agent once. */
export function arrangeWorkspaceAgents(
  rows: readonly Row[],
  workers?: WorkersBoard,
): Row[] {
  if (!workers?.coordinator) return [...rows];
  const byTab = new Map(rows.map((row) => [row.tabId, row]));
  const used = new Set<number>();
  const out: Row[] = [];
  const coordinator = workers.coordinator;
  if (coordinator.tabId != null) {
    const existing = byTab.get(coordinator.tabId);
    out.push(
      existing
        ? { ...existing, role: "coordinator" }
        : {
            tabId: coordinator.tabId,
            title: coordinator.name?.trim() || "coordinator",
            name: displayAgent(coordinator.provider ?? ""),
            status: coordinator.state === "running" ? "running" : "ended",
            role: "coordinator",
          },
    );
    used.add(coordinator.tabId);
  }
  for (const child of workers.children) {
    if (child.tabId == null || used.has(child.tabId)) continue;
    const existing = byTab.get(child.tabId);
    out.push(
      existing
        ? { ...existing, child: true, role: "worker" }
        : {
            tabId: child.tabId,
            title: child.title?.trim() || child.tabName?.trim() || "worker",
            name: displayAgent(child.provider ?? ""),
            status: child.status ?? "running",
            child: true,
            role: "worker",
          },
    );
    used.add(child.tabId);
  }
  for (const row of rows) if (!used.has(row.tabId)) out.push(row);
  return out;
}

type Hooks = "off" | "on" | "enabling" | "enabled" | { error: string };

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

const clockTime = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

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
      : (managed?.phase ?? (session ? sessionStatus(session) : activity));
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
    if (session && status === "quiet" && session.quietSince)
      row.quietSince = session.quietSince;
    if (session && session.provenance !== "hook") row.silent = session.agent;
    if (typeof updatedAt === "number" && updatedAt > 0)
      row.updatedAt = updatedAt;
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
    const leafId = tab.agent.pane;
    const key = leafId == null ? null : `${tab.id}:${leafId}`;
    if (key !== null && seen.has(key)) continue;
    const row: Row = {
      tabId: tab.id,
      title,
      name: displayAgent(tab.agent.kind ?? ""),
      status:
        tab.agent.silent && tab.agent.state === "idle"
          ? "running"
          : tab.agent.state,
    };
    if (tab.agent.silent && tab.agent.kind) row.silent = tab.agent.kind;
    if (tab.agent.quietSince) row.quietSince = tab.agent.quietSince;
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
  /** The space's shells run on the host, whose agent settings hooks change. */
  local?: boolean;
  launch?(): void;
  workers?: WorkersBoard;
  adopt?: (tabId: number, pane: number) => void | Promise<void>;
}) {
  const rawRows = createMemo(() =>
    workspaceAgents(
      props.spaceId,
      props.tabs,
      props.entities,
      props.remoteTabs,
    ),
  );
  const rows = createMemo(() =>
    arrangeWorkspaceAgents(rawRows(), props.workers),
  );
  const [adoptError, setAdoptError] = createSignal("");
  const canAdopt = (row: Row) =>
    !!props.local &&
    !!props.adopt &&
    row.leafId != null &&
    !row.child &&
    row.role !== "coordinator" &&
    props.workers?.coordinator?.state !== "running";
  async function adopt(tabId: number, pane: number) {
    setAdoptError("");
    try {
      await props.adopt?.(tabId, pane);
    } catch (error) {
      setAdoptError(errorMessage(error));
    }
  }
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
        foldActivity(prev, snapshot.spaceId, snapshot.rows, snapshot.liveTabs),
      );
    },
  );
  // Kept here: a row is rebuilt on every status change.
  const [hooks, setHooks] = createSignal<Record<string, Hooks>>({});
  const setHook = (agent: string, value: Hooks) =>
    setHooks((prev) => ({ ...prev, [agent]: value }));
  createEffect(
    () =>
      props.local
        ? [...new Set(rows().map((row) => row.silent))]
            .filter((id) =>
              AGENT_LAUNCHERS.some((a) => a.id === id && a.supportsHooks),
            )
            .sort()
            .join()
        : "",
    (key) => {
      const agents = key ? key.split(",") : [];
      setHooks((prev) =>
        Object.fromEntries(
          Object.entries(prev).filter(([agent]) => agents.includes(agent)),
        ),
      );
      let current = true;
      for (const agent of agents)
        void commands
          .agentHooksStatus(agent)
          .then((on) => {
            if (current)
              setHooks((prev) =>
                prev[agent] ? prev : { ...prev, [agent]: on ? "on" : "off" },
              );
          })
          .catch(() => undefined);
      return () => {
        current = false;
      };
    },
  );
  const enable = async (agent: string) => {
    setHook(agent, "enabling");
    try {
      await commands.agentEnableHooks(agent);
      setHook(agent, "enabled");
    } catch (error) {
      setHook(agent, { error: String(error) });
    }
  };
  const hookNote = (agent: string, name: string, managed: boolean) => {
    const state = hooks()[agent];
    const trust =
      agent === "codex"
        ? " Codex asks you to trust new hooks: allow them."
        : "";
    if (state === "enabled") return `Hooks are on. Restart ${name}.${trust}`;
    if (state === "on") {
      if (agent === "codex") {
        if (managed) return undefined;
        return "Codex reports its status after your first message. If it asks about hooks, allow them. If it stays unknown, close Codex and run codex --no-daemon.";
      }
      return `Hooks are on, but ${name} has not reported yet.${trust}`;
    }
    if (typeof state === "object")
      return `Could not turn on hooks: ${state.error}`;
    return "Terax's hooks are off, so its status is unknown.";
  };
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
          <div class="flex flex-col items-start gap-2 p-3 text-koma-dim">
            <p>
              No agents here yet: type claude or codex in a terminal, or launch
              one.
            </p>
            <Show when={props.launch}>
              <Button
                variant="outline"
                size="sm"
                onClick={() => props.launch?.()}
              >
                Launch agents
              </Button>
            </Show>
          </div>
        }
      >
        {(group) => (
          <div>
            <h3 class="truncate border-b border-koma-border bg-koma-hover px-2 py-1 text-[11px] text-koma-dim">
              {group.title}
            </h3>
            <For each={group.leaves}>
              {({ row: activityRow, activity }) => {
                const row = activityRow as Row;
                // Prefer the folded, stale-replay-rejected status when we have
                // one; fall back to the live row for untracked leaves.
                const shownStatus = activity?.raw ?? row.status;
                return (
                  <>
                    <button
                      type="button"
                      data-agent-row={row.role ?? "other"}
                      data-child={row.child ? "true" : undefined}
                      class={[
                        "flex w-full flex-col gap-1 border-b border-koma-border p-2 text-left hover:bg-koma-hover",
                        row.child ? "pl-8" : "pl-4",
                      ]}
                      onClick={() => props.open(row.tabId, row.leafId)}
                    >
                      <span class="w-full truncate">{row.name}</span>
                      <span class="flex w-full items-center gap-2 text-[11px]">
                        <span
                          class={
                            /attention|needs-|error/.test(shownStatus)
                              ? "text-amber-600 dark:text-amber-400"
                              : shownStatus === "quiet"
                                ? "text-koma-dim"
                                : "text-koma-accent"
                          }
                          aria-label={
                            activity && activity.history.length > 1
                              ? `${shownStatus}, history ${activity.history.join(", ")}`
                              : undefined
                          }
                        >
                          {shownStatus.replaceAll("-", " ")}
                          {shownStatus === "quiet" && row.quietSince
                            ? ` since ${clockTime(row.quietSince)}`
                            : ""}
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
                    <Show when={canAdopt(row)}>
                      <div class="border-b border-koma-border px-2 pb-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            if (row.leafId != null)
                              void adopt(row.tabId, row.leafId);
                          }}
                        >
                          Let it use workers
                        </Button>
                      </div>
                    </Show>
                    <Show
                      when={row.silent && hooks()[row.silent] && row.silent}
                    >
                      {(agent) => (
                        <Show when={hookNote(agent(), row.name, !!row.role)}>
                          {(note) => (
                            <div class="flex flex-col items-start gap-1.5 border-b border-koma-border p-2 pl-4 text-[11px] text-koma-dim">
                              <p
                                class="break-words"
                                role={
                                  typeof hooks()[agent()] === "object"
                                    ? "alert"
                                    : "status"
                                }
                              >
                                {note()}
                              </p>
                              <Show
                                when={
                                  !["on", "enabled"].includes(
                                    hooks()[agent()] as string,
                                  )
                                }
                              >
                                <Button
                                  variant="outline"
                                  size="sm"
                                  disabled={hooks()[agent()] === "enabling"}
                                  onClick={() => void enable(agent())}
                                >
                                  {hooks()[agent()] === "enabling"
                                    ? "Turning on"
                                    : "Turn on status"}
                                </Button>
                              </Show>
                            </div>
                          )}
                        </Show>
                      )}
                    </Show>
                  </>
                );
              }}
            </For>
          </div>
        )}
      </For>
      <Show when={adoptError()}>
        <p role="alert" class="select-text break-words p-2 text-destructive">
          {adoptError()}
        </p>
      </Show>
    </section>
  );
}
