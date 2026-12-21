import type { AgentEntity_Serialize, Tab_Serialize } from "@/core/commands";
import { displayAgent } from "@/features/agents";
import type { RemoteTab } from "@/web/tabs";
import { createMemo, For } from "solid-js";

type Row = {
  tabId: number;
  leafId?: number;
  title: string;
  name: string;
  status: string;
};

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
  for (const tab of remoteTabs ?? []) {
    const title = titles.get(tab.id);
    if (
      tab.spaceId !== spaceId ||
      tab.kind !== "terminal" ||
      !tab.agent ||
      title === undefined
    )
      continue;
    rows.push({
      tabId: tab.id,
      title,
      name: displayAgent(tab.agent.kind ?? ""),
      status: tab.agent.state,
    });
  }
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
    rows.push({
      tabId,
      leafId,
      title,
      name: displayAgent(session?.agent ?? ""),
      status,
    });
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
  return (
    <section
      aria-label="Workspace agents"
      class="h-full overflow-y-auto text-xs"
    >
      <h2 class="flex h-9 items-center gap-2 border-b border-koma-border px-2">
        Agents <span class="truncate text-koma-dim">{props.name}</span>
      </h2>
      <For
        each={rows()}
        fallback={
          <p class="p-3 text-koma-dim">No agents detected in this space.</p>
        }
      >
        {(row) => (
          <button
            type="button"
            class="flex w-full flex-col gap-1 border-b border-koma-border p-2 text-left hover:bg-koma-hover"
            onClick={() => props.open(row.tabId, row.leafId)}
          >
            <span class="truncate w-full">{row.name}</span>
            <span class="flex w-full items-center gap-2 text-[11px]">
              <span class="flex-1 truncate text-koma-dim">{row.title}</span>
              <span
                class={
                  /attention|needs-|error/.test(row.status)
                    ? "text-amber-600 dark:text-amber-400"
                    : "text-koma-accent"
                }
              >
                {row.status.replaceAll("-", " ")}
              </span>
            </span>
          </button>
        )}
      </For>
    </section>
  );
}
