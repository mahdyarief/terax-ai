import { agentSettings, enabledAgentProfiles } from "@/features/agents";
import { Button } from "@/ui/button";
import {
  createEffect,
  createSignal,
  For,
  Loading,
  lazy,
  Match,
  onCleanup,
  Show,
  Switch,
  untrack,
} from "solid-js";
import AgentSelect, { agentName } from "./AgentSelect";
import { CoordinatorRow } from "./CoordinatorPage";
import TaskRow, {
  AllowedNotice,
  coordinatorReachNotice,
  createMinuteClock,
  finishedTask,
  isTypingPaste,
  runTask,
  TaskItemRow,
  type TaskRowData,
  TOOLS_NOTICE,
} from "./TaskRow";
import type { Member, TaskItem, WorkerSession } from "./WorkerPanel";

const WorkerWorktrees = lazy(() => import("./WorkerWorktrees"));

const DONE_RUN_STATES = new Set([
  "failed",
  "done",
  "stopped",
  "ended",
  "unknown",
  "complete",
]);

function rowKey(item: TaskRowData) {
  return `${item.kind}:${item.id}`;
}

const GROUPS = [
  { key: "needs_you", label: "Needs you", status: "needs_you" },
  { key: "in_progress", label: "In progress", status: "in_progress" },
  { key: "waiting", label: "Waiting", status: "waiting" },
  { key: "planned", label: "Planned", status: "planned" },
] as const;

type Entry = {
  key: string;
  kind: "header" | "more" | "task";
  group?: string;
  count?: number;
  remaining?: number;
  task?: TaskItem;
};

export default function TasksPage(props: {
  session: WorkerSession;
  onOpenDraft?: () => void;
}) {
  const session = props.session;
  const now = createMinuteClock();
  const [showTrees, setShowTrees] = createSignal(false);
  const [closedOpen, setClosedOpen] = createSignal(false);
  const [plannedLimit, setPlannedLimit] = createSignal(10);
  const [opened, setOpened] = createSignal<Set<number>>(new Set());
  const [menuIds, setMenuIds] = createSignal<Set<number>>(new Set());
  const [confirmOpen, setConfirmOpen] = createSignal(false);
  const [focusLocked, setFocusLocked] = createSignal(false);
  let listRef: HTMLDivElement | undefined;
  let focusTimer: ReturnType<typeof setTimeout> | undefined;
  const clearFocusTimer = () => {
    if (focusTimer !== undefined) {
      clearTimeout(focusTimer);
      focusTimer = undefined;
    }
  };
  const holdFocus = () => {
    clearFocusTimer();
    setFocusLocked(true);
    focusTimer = setTimeout(() => {
      focusTimer = undefined;
      setFocusLocked(false);
    }, 5000);
  };
  const releaseFocus = () => {
    clearFocusTimer();
    setFocusLocked(false);
  };
  onCleanup(clearFocusTimer);
  createEffect(
    () => session.key,
    () => {
      setMenuIds(new Set<number>());
      setConfirmOpen(false);
    },
  );
  const tasks = () => session.catalog()?.tasks;
  const hasTaskList = () => tasks() !== undefined;

  const canStart = () => {
    const result = session.catalog();
    if (!result) return false;
    if (result.canStart !== undefined) return result.canStart;
    if (result.canManage !== undefined) return result.canManage;
    return true;
  };
  const coordinatorState = () => session.catalog()?.coordinatorState;
  const liveCoordinator = () => {
    const state = coordinatorState();
    if (state) return state.state === "running";
    return session.catalog()?.coordinator !== undefined;
  };
  const coordinatorName = () =>
    coordinatorState()?.name ??
    session.catalog()?.coordinatorName ??
    "coordinator";
  const coordinatorLine = () => {
    const state = coordinatorState();
    if (state) return state.name ?? "coordinator";
    if (
      session.catalog()?.coordinatorName ||
      session.catalog()?.coordinator !== undefined
    )
      return session.catalog()?.coordinatorName ?? "coordinator";
    return "";
  };
  const coordinatorReach = () => coordinatorReachNotice(coordinatorState());

  const needs = () =>
    session
      .runs()
      .filter(
        (run) =>
          run.status === "question" ||
          (run.status === "waiting_paste" && !isTypingPaste(run)),
      )
      .map(runTask);
  const done = () => [
    ...(session.catalog()?.finished ?? []).map(finishedTask),
    ...session
      .runs()
      .filter((run) => DONE_RUN_STATES.has(run.status))
      .map(runTask),
  ];
  const running = () =>
    session
      .runs()
      .filter(
        (run) =>
          run.status !== "question" &&
          !DONE_RUN_STATES.has(run.status) &&
          (run.status !== "waiting_paste" || isTypingPaste(run)),
      )
      .map(runTask);

  function continueTask(item: TaskRowData) {
    const provider =
      item.provider ?? enabledAgentProfiles(agentSettings())[0]?.id ?? "claude";
    session.startFromTask(item, provider);
    props.onOpenDraft?.();
  }

  const liveTasks = () => tasks() ?? [];
  const openGroup = (status: string) => {
    const list = liveTasks().filter(
      (task) =>
        task.status === status &&
        task.status !== "done" &&
        task.status !== "canceled",
    );
    return list.sort((a, b) => a.id - b.id);
  };
  const closedTasks = () =>
    liveTasks()
      .filter((task) => task.status === "done" || task.status === "canceled")
      .sort(
        (a, b) =>
          (b.updatedAt ?? b.createdAt ?? b.id) -
            (a.updatedAt ?? a.createdAt ?? a.id) || b.id - a.id,
      );

  const buildOrder = () => {
    const keys: string[] = [];
    for (const group of GROUPS) {
      const list = openGroup(group.status);
      if (!list.length) continue;
      keys.push(`h:${group.key}`);
      const limit = group.key === "planned" ? plannedLimit() : list.length;
      for (const task of list.slice(0, limit)) keys.push(`t:${task.id}`);
      if (group.key === "planned" && list.length > limit)
        keys.push("m:planned");
    }
    const closed = closedTasks();
    if (closed.length) {
      keys.push("h:closed");
      if (closedOpen()) for (const task of closed) keys.push(`t:${task.id}`);
    }
    return keys;
  };

  const locked = () =>
    menuIds().size > 0 ||
    confirmOpen() ||
    focusLocked() ||
    !!session.confirmStop();
  const [order, setOrder] = createSignal<string[]>([]);
  let lastLimit = -1;
  let lastClosed = false;
  let knownIds = new Set<number>();

  function setOrderKeepingPlace(next: string[]) {
    const active = document.activeElement;
    let row: HTMLElement | undefined;
    let scroller: HTMLElement | undefined;
    let top = 0;
    let scroll = 0;
    if (active instanceof HTMLElement && listRef?.contains(active)) {
      row = active.closest<HTMLElement>("article[data-task-id]") ?? undefined;
      let node: HTMLElement | null = listRef.parentElement;
      while (node) {
        const style = getComputedStyle(node);
        if (/(auto|scroll)/.test(style.overflowY)) {
          scroller = node;
          break;
        }
        node = node.parentElement;
      }
      if (row) top = row.getBoundingClientRect().top;
      scroll = scroller?.scrollTop ?? 0;
    }
    setOrder(next);
    if (!row) return;
    queueMicrotask(() => {
      if (!row?.isConnected) return;
      if (scroller) {
        const delta = row.getBoundingClientRect().top - top;
        if (delta) {
          const max = Math.max(
            0,
            scroller.scrollHeight - scroller.clientHeight,
          );
          scroller.scrollTop = Math.max(0, Math.min(max, scroll + delta));
        }
      }
      if (
        active instanceof HTMLElement &&
        document.activeElement !== active &&
        active.isConnected
      )
        active.focus({ preventScroll: true });
    });
  }

  function mergeOrder(
    current: string[],
    fresh: string[],
    tasks: TaskItem[],
    closedNow: boolean,
    newIds: Set<number>,
  ) {
    const byId = new Map(tasks.map((task) => [task.id, task]));
    const merged = current.filter((key) => {
      if (key.startsWith("t:")) return byId.has(Number(key.slice(2)));
      if (key === "m:planned") return fresh.includes(key);
      if (key.startsWith("h:")) return true;
      return false;
    });
    const present = new Set(merged);
    const freshIndex = new Map(fresh.map((key, index) => [key, index]));
    const closedStatus = (task: TaskItem) =>
      task.status === "done" || task.status === "canceled";
    const groupOrder = (key: string) => {
      if (key.startsWith("h:")) {
        const group = key.slice(2);
        if (group === "closed") return GROUPS.length;
        const index = GROUPS.findIndex((item) => item.key === group);
        return index >= 0 ? index : undefined;
      }
      if (key.startsWith("t:")) {
        const task = byId.get(Number(key.slice(2)));
        if (!task) return undefined;
        if (closedStatus(task)) return GROUPS.length;
        const index = GROUPS.findIndex((item) => item.key === task.status);
        return index >= 0 ? index : undefined;
      }
      return undefined;
    };
    const insertHeader = (key: string) => {
      const order = groupOrder(key) ?? GROUPS.length;
      const at = merged.findIndex((item) => {
        const itemOrder = groupOrder(item);
        return (
          itemOrder !== undefined && itemOrder > order && item.startsWith("h:")
        );
      });
      if (at === -1) merged.push(key);
      else merged.splice(at, 0, key);
      present.add(key);
    };
    const taskBefore = (a: TaskItem, b: TaskItem) => {
      const aKey = `t:${a.id}`;
      const bKey = `t:${b.id}`;
      const ai = freshIndex.get(aKey);
      const bi = freshIndex.get(bKey);
      if (ai !== undefined && bi !== undefined) return ai < bi;
      if (closedStatus(a)) {
        const at = a.updatedAt ?? a.createdAt ?? a.id;
        const bt = b.updatedAt ?? b.createdAt ?? b.id;
        return bt - at > 0 || (bt === at && a.id > b.id);
      }
      return a.id < b.id;
    };
    const insertTask = (key: string, task: TaskItem) => {
      const group = closedStatus(task)
        ? "closed"
        : GROUPS.find((item) => item.key === task.status)?.key;
      if (!group) return;
      const headerKey = `h:${group}`;
      if (!present.has(headerKey)) insertHeader(headerKey);
      const headerAt = merged.indexOf(headerKey);
      if (headerAt === -1) return;
      let end = merged.length;
      for (let j = headerAt + 1; j < merged.length; j++)
        if (merged[j].startsWith("h:")) {
          end = j;
          break;
        }
      const section: { key: string; at: number; task?: TaskItem }[] = [];
      for (let j = headerAt + 1; j < end; j++)
        if (merged[j].startsWith("t:")) {
          section.push({
            key: merged[j],
            at: j,
            task: byId.get(Number(merged[j].slice(2))),
          });
        }
      let insertAt = -1;
      for (const item of section) {
        if (item.task && taskBefore(task, item.task)) {
          insertAt = item.at;
          break;
        }
      }
      if (insertAt === -1)
        insertAt = section.length
          ? section[section.length - 1].at + 1
          : headerAt + 1;
      merged.splice(insertAt, 0, key);
      present.add(key);
    };
    for (let i = 0; i < fresh.length; i++) {
      const key = fresh[i];
      if (present.has(key)) continue;
      if (key.startsWith("h:")) {
        insertHeader(key);
        continue;
      }
      if (key.startsWith("t:")) {
        const task = byId.get(Number(key.slice(2)));
        if (!task) continue;
        if (closedStatus(task) && !closedNow) continue;
        insertTask(key, task);
        continue;
      }
      if (key === "m:planned") {
        const almost = merged.indexOf("h:planned");
        if (almost === -1) {
          merged.push(key);
        } else {
          let end = merged.length;
          for (let j = almost + 1; j < merged.length; j++)
            if (merged[j].startsWith("h:")) {
              end = j;
              break;
            }
          merged.splice(end, 0, key);
        }
        present.add(key);
      }
    }
    for (const task of tasks) {
      if (!newIds.has(task.id)) continue;
      const key = `t:${task.id}`;
      if (present.has(key)) continue;
      if (closedStatus(task) && !closedNow) continue;
      insertTask(key, task);
    }
    return merged;
  }

  createEffect(
    () => ({
      next: buildOrder(),
      limit: plannedLimit(),
      closed: closedOpen(),
      isLocked: locked(),
      tasks: liveTasks(),
    }),
    ({ next, limit, closed, isLocked, tasks }) => {
      const current = untrack(order);
      const newIds = new Set(
        tasks.filter((task) => !knownIds.has(task.id)).map((task) => task.id),
      );
      knownIds = new Set(tasks.map((task) => task.id));
      const localChanged = limit !== lastLimit || closed !== lastClosed;
      lastLimit = limit;
      lastClosed = closed;
      if (!isLocked || localChanged) {
        if (current.join("\u0000") !== next.join("\u0000"))
          setOrderKeepingPlace(next);
        return;
      }
      const merged = mergeOrder(current, next, tasks, closed, newIds);
      if (current.join("\u0000") !== merged.join("\u0000"))
        setOrderKeepingPlace(merged);
    },
  );

  const entries = (): Entry[] => {
    const byId = new Map(liveTasks().map((task) => [task.id, task]));
    const keys = [...order()];
    const result: Entry[] = [];
    for (const key of keys) {
      if (key.startsWith("t:")) {
        const id = Number(key.slice(2));
        const task = byId.get(id);
        if (!task) continue;
        if (
          (task.status === "done" || task.status === "canceled") &&
          !closedOpen() &&
          order().includes(key)
        ) {
          // Closed rows stay out of the DOM until the group is opened.
          if (!closedOpen()) continue;
        }
        result.push({ key, kind: "task", task });
        continue;
      }
      if (key === "h:closed") {
        result.push({
          key,
          kind: "header",
          group: "closed",
          count: closedTasks().length,
        });
        continue;
      }
      if (key === "m:planned") {
        const remaining = Math.max(
          0,
          openGroup("planned").length - plannedLimit(),
        );
        if (remaining) result.push({ key, kind: "more", remaining });
        continue;
      }
      if (key.startsWith("h:")) {
        const group = key.slice(2);
        const found = GROUPS.find((item) => item.key === group);
        if (!found) continue;
        const count = openGroup(found.status).length;
        if (count) result.push({ key, kind: "header", group, count });
      }
    }
    return result;
  };

  const setMenuOpen = (id: number, open: boolean) => {
    setMenuIds((previous) => {
      const next = new Set(previous);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  };
  const toggleOpened = (id: number) => {
    setOpened((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const openRow = (id: number) => {
    setOpened((previous) => {
      if (previous.has(id)) return previous;
      const next = new Set(previous);
      next.add(id);
      return next;
    });
  };

  const groupLabel = (key: string) =>
    key === "closed"
      ? "Closed"
      : (GROUPS.find((group) => group.key === key)?.label ?? key);
  const [needsSpoken, setNeedsSpoken] = createSignal("");
  let knownNeeds = new Set<number>();
  let needsSpace = "";
  createEffect(
    () => ({ key: session.key, tasks: liveTasks() }),
    ({ key, tasks }) => {
      if (key !== needsSpace) {
        needsSpace = key;
        knownNeeds = new Set<number>();
        setNeedsSpoken("");
      }
      const needs = tasks.filter((task) => task.status === "needs_you");
      const fresh = needs.filter((task) => !knownNeeds.has(task.id));
      knownNeeds = new Set(needs.map((task) => task.id));
      if (fresh.length)
        setNeedsSpoken(
          fresh.map((task) => `${task.title} needs you`).join(". "),
        );
    },
  );

  return (
    <section aria-label="Tasks" class="flex min-w-0 flex-col gap-3">
      <Show when={coordinatorLine()}>
        <CoordinatorRow session={session} />
      </Show>
      <Show when={coordinatorReach()}>
        {(line) => (
          <p
            role="status"
            aria-live="polite"
            class="min-w-0 break-words text-koma-dim"
          >
            {line()}
          </p>
        )}
      </Show>
      <AllowedNotice
        allowed={session.catalog()?.allowed}
        canAllow={session.catalog()?.canAllow}
        disabled={session.busy()}
        onEnd={() => void session.endAllow()}
      />

      <Show
        when={hasTaskList()}
        fallback={
          <>
            <Show when={needs().length > 0}>
              <section
                aria-label="Needs you"
                class="flex min-w-0 flex-col gap-1"
              >
                <h3 class="flex items-center gap-2 border-b border-koma-border pb-1 text-[11px] font-semibold text-koma-dim">
                  <span>Needs you</span>
                  <span>{needs().length}</span>
                </h3>
                <For each={needs()} keyed={(item) => rowKey(item)}>
                  {(item) => (
                    <TaskRow
                      item={item()}
                      session={session}
                      now={now}
                      onContinue={canStart() ? continueTask : undefined}
                    />
                  )}
                </For>
              </section>
            </Show>
            <Show when={running().length > 0}>
              <section aria-label="Running" class="flex min-w-0 flex-col gap-1">
                <h3 class="flex items-center gap-2 border-b border-koma-border pb-1 text-[11px] font-semibold text-koma-dim">
                  <span>Running</span>
                  <span>{running().length}</span>
                </h3>
                <For each={running()} keyed={(item) => rowKey(item)}>
                  {(item) => (
                    <TaskRow
                      item={item()}
                      session={session}
                      now={now}
                      onContinue={canStart() ? continueTask : undefined}
                    />
                  )}
                </For>
              </section>
            </Show>
            <Show when={done().length > 0}>
              <section
                aria-label="Done and failed"
                class="flex min-w-0 flex-col gap-1"
              >
                <h3 class="flex items-center gap-2 border-b border-koma-border pb-1 text-[11px] font-semibold text-koma-dim">
                  <span class="min-w-0 flex-1 truncate">Done and failed</span>
                  <span>{done().length}</span>
                  <Show when={session.catalog()?.canClear}>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={session.busy()}
                      onClick={() => void session.clearTasks()}
                    >
                      Clear
                    </Button>
                  </Show>
                </h3>
                <For each={done()} keyed={(item) => rowKey(item)}>
                  {(item) => (
                    <TaskRow
                      item={item()}
                      session={session}
                      now={now}
                      onContinue={canStart() ? continueTask : undefined}
                    />
                  )}
                </For>
              </section>
            </Show>
          </>
        }
      >
        <Show when={liveTasks().length === 0}>
          <Show
            when={liveCoordinator()}
            fallback={
              <p class="break-words py-2 text-koma-dim">
                Tasks the agents write appear here.
              </p>
            }
          >
            <p class="break-words py-2 text-koma-dim">
              No tasks yet. Tell {coordinatorName()} what you want in its tab.
              It writes the tasks here.
            </p>
          </Show>
        </Show>
        <Show when={liveTasks().length > 0}>
          <div role="status" aria-live="polite" class="sr-only">
            {needsSpoken()}
          </div>
          <div
            ref={(el) => {
              listRef = el;
            }}
            role="list"
            aria-label="Task list"
            class="agents-task-list min-w-0"
            onFocusIn={() => holdFocus()}
            onFocusOut={(event) => {
              const next = event.relatedTarget as Node | null;
              if (!next || !listRef?.contains(next)) releaseFocus();
            }}
            onKeyDown={() => holdFocus()}
            onPointerDown={() => holdFocus()}
            onClick={() => holdFocus()}
          >
            <For each={entries()} keyed={(entry) => entry.key}>
              {(entry) => (
                <Switch>
                  <Match when={entry().kind === "header"}>
                    <h3 class="flex min-w-0 items-center gap-2 border-b border-koma-border pt-2 pb-1 text-[11px] font-semibold text-koma-dim">
                      <span>{groupLabel(entry().group ?? "")}</span>
                      <span>{entry().count}</span>
                      <span class="min-w-0 flex-1" />
                      <Show when={entry().group === "closed"}>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setClosedOpen(!closedOpen())}
                        >
                          {closedOpen() ? "Hide" : "Show"}
                        </Button>
                        <Show when={session.catalog()?.canClear}>
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={session.busy()}
                            onClick={() => void session.clearTasks()}
                          >
                            Clear
                          </Button>
                        </Show>
                      </Show>
                    </h3>
                  </Match>
                  <Match when={entry().kind === "more"}>
                    <div class="py-1">
                      <Button
                        variant="ghost"
                        onClick={() => setPlannedLimit((limit) => limit + 20)}
                      >
                        Show {Math.min(20, entry().remaining ?? 0)} more
                      </Button>
                    </div>
                  </Match>
                  <Match when={entry().kind === "task"}>
                    <TaskItemRow
                      task={entry().task!}
                      session={session}
                      now={now}
                      opened={opened().has(entry().task!.id)}
                      onToggleOpened={() => toggleOpened(entry().task!.id)}
                      onOpen={() => openRow(entry().task!.id)}
                      onMenuOpen={setMenuOpen}
                      onConfirmOpen={setConfirmOpen}
                      onContinue={canStart() ? continueTask : undefined}
                      proposals={session.catalog()?.proposals}
                    />
                  </Match>
                </Switch>
              )}
            </For>
          </div>
        </Show>
      </Show>

      <Show
        when={
          session.worktreeRoot() &&
          session.onOpenWorktree &&
          session.worktreeRoot()
        }
        keyed
      >
        {(folder) => (
          <details onToggle={(e) => setShowTrees(e.currentTarget.open)}>
            <summary>Isolated Git worktrees</summary>
            <Show when={showTrees()}>
              <Loading>
                <WorkerWorktrees
                  root={folder}
                  onOpen={(path) => session.onOpenWorktree?.(path)}
                />
              </Loading>
            </Show>
          </details>
        )}
      </Show>
    </section>
  );
}

export function DraftForm(props: { session: WorkerSession }) {
  const session = props.session;
  const frozen = () => session.busy() || !!session.approval();
  const roleValue = (member: Member, i: number) => (
    <select
      aria-label={`Worker ${i + 1} role`}
      class="min-w-0 border border-koma-border bg-koma-bg text-xs"
      value={member.role ?? ""}
      disabled={frozen()}
      onChange={(e) => {
        const role = session
          .catalog()
          ?.roles?.find((r) => r.id === e.currentTarget.value);
        session.update(i, {
          role: role?.id ?? (e.currentTarget.value || undefined),
          provider: role?.provider ?? member.provider,
        });
      }}
    >
      <option value="" selected={!member.role}>
        Custom
      </option>
      <Show
        when={
          member.role &&
          !session.catalog()?.roles?.some((r) => r.id === member.role)
        }
      >
        <option value={member.role} selected>
          {member.role}
        </option>
      </Show>
      <For each={session.catalog()?.roles}>
        {(role) => (
          <option value={role.id} selected={member.role === role.id}>
            {role.id}
          </option>
        )}
      </For>
    </select>
  );
  return (
    <Show when={session.formOpen()}>
      <div class="flex min-w-0 flex-col gap-3 border-t border-koma-border pt-2">
        <p class="break-words text-koma-dim">
          Coordinator stays in focus. 1–3 CLI workers open in background tabs.
          Keep secrets out of briefs.
        </p>
        <For each={session.draft()} keyed={false}>
          {(member, i) => (
            <div class="flex min-w-0 flex-col gap-2 border-t border-koma-border pt-2">
              <Show when={member().origin || member().task !== undefined}>
                <p class="break-words text-koma-dim">
                  Continues{" "}
                  {session.continueLabel() ??
                    member().title ??
                    member().origin ??
                    "this task"}
                </p>
              </Show>
              <label class="flex min-w-0 flex-col gap-1">
                Title (optional)
                <input
                  aria-label={`Worker ${i + 1} title`}
                  class="min-w-0 border border-koma-border bg-koma-bg text-xs"
                  value={member().title ?? ""}
                  readonly={frozen()}
                  onInput={(e) =>
                    session.update(i, {
                      title: e.currentTarget.value || undefined,
                    })
                  }
                />
              </label>
              <div class="flex min-w-0 flex-wrap items-end gap-2">
                <label class="flex min-w-0 flex-1 flex-col gap-1">
                  Worker {i + 1} tab name
                  <input
                    aria-label={`Worker ${i + 1} tab name`}
                    class="min-w-0 border border-koma-border bg-koma-bg text-xs"
                    value={member().tabName}
                    readonly={frozen()}
                    onInput={(e) =>
                      session.update(i, {
                        tabName: e.currentTarget.value,
                      })
                    }
                  />
                </label>
                <label class="flex min-w-0 flex-col gap-1">
                  Agent
                  <AgentSelect
                    label={`Worker ${i + 1} agent`}
                    value={member().provider}
                    disabled={frozen() || !!member().role}
                    onChange={(provider) => session.update(i, { provider })}
                  />
                </label>
                <Show when={session.draft().length > 1}>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={frozen()}
                    aria-label={`Remove worker ${i + 1}`}
                    onClick={() => session.removeWorker(i)}
                  >
                    Remove
                  </Button>
                </Show>
              </div>
              <label class="flex min-w-0 flex-col gap-1">
                Model (optional)
                <input
                  aria-label={`Worker ${i + 1} model`}
                  class="min-w-0 border border-koma-border bg-koma-bg text-xs"
                  placeholder="CLI default"
                  value={member().model ?? ""}
                  readonly={frozen()}
                  onInput={(e) =>
                    session.update(i, {
                      model: e.currentTarget.value || undefined,
                    })
                  }
                />
              </label>
              <label class="flex min-w-0 flex-col gap-1">
                Role
                {roleValue(member(), i)}
              </label>
              <Show when={session.catalog()?.skills?.length}>
                <details>
                  <summary>Additional skills</summary>
                  <For each={session.catalog()?.skills}>
                    {(id) => (
                      <div class="grid grid-cols-2 gap-1">
                        <span class="col-span-2 truncate" title={id}>
                          {id}
                        </span>
                        <For each={["skills", "taskSkills"] as const}>
                          {(field) => (
                            <label>
                              <input
                                type="checkbox"
                                disabled={frozen()}
                                checked={member()[field]?.includes(id) ?? false}
                                onChange={(e) => {
                                  const current = member()[field] ?? [];
                                  session.update(i, {
                                    [field]: e.currentTarget.checked
                                      ? [...current, id]
                                      : current.filter((x) => x !== id),
                                  });
                                }}
                              />{" "}
                              {field === "skills" ? "Worker" : "Task"}
                            </label>
                          )}
                        </For>
                      </div>
                    )}
                  </For>
                </details>
              </Show>
              <label class="flex min-w-0 flex-col gap-1">
                Brief · {member().tabName || "untitled"} ·{" "}
                {agentName(member().provider)}
                <textarea
                  aria-label={`Worker ${i + 1} brief`}
                  class="min-h-20 min-w-0 resize-y border border-koma-border bg-koma-bg text-xs"
                  value={member().brief}
                  readonly={frozen()}
                  onInput={(e) =>
                    session.update(i, {
                      brief: e.currentTarget.value,
                    })
                  }
                />
              </label>
            </div>
          )}
        </For>
        <Show when={session.draft().length < 3}>
          <Button
            size="sm"
            variant="outline"
            disabled={frozen()}
            onClick={() => session.addWorker()}
          >
            Add worker
          </Button>
        </Show>
        <Show when={session.touched() && !session.approval()}>
          <Show
            when={session.confirmDiscard()}
            fallback={
              <Button
                size="sm"
                variant="ghost"
                disabled={frozen()}
                onClick={() => session.setConfirmDiscard(true)}
              >
                Discard draft
              </Button>
            }
          >
            <div
              role="group"
              aria-label="Confirm discard draft"
              class="flex flex-col gap-1 border-l-2 border-destructive pl-2 text-xs"
            >
              <p>Discard this unsent worker draft?</p>
              <div class="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={frozen()}
                  onClick={() => session.discard()}
                >
                  Confirm discard
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => session.setConfirmDiscard(false)}
                >
                  Continue editing
                </Button>
              </div>
            </div>
          </Show>
        </Show>
        <Show when={!session.tabNamesValid(session.draft())}>
          <p class="break-words text-koma-dim" aria-live="polite">
            Each worker needs a unique tab name.
          </p>
        </Show>
        <Show when={!session.modelsValid(session.draft())}>
          <p class="break-words text-koma-dim" aria-live="polite">
            A model name has up to 64 letters, digits or . _ : / [ ] - and does
            not start with a dash.
          </p>
        </Show>
        <Show when={!session.approval()}>
          <Button
            size="sm"
            disabled={
              session.busy() ||
              !session.tabNamesValid(session.draft()) ||
              !session.modelsValid(session.draft()) ||
              session.draft().some((m) => !m.brief.trim())
            }
            onClick={() => session.review()}
          >
            Review tasks
          </Button>
        </Show>
        <Show when={session.approval()}>
          {(_id) => (
            <div class="flex min-w-0 flex-wrap gap-2">
              <For each={session.draft()}>
                {(member, i) => (
                  <section
                    aria-label={`Review ${member.tabName}`}
                    class="flex w-full min-w-0 flex-col gap-1 border-t border-koma-border pt-2"
                  >
                    <strong class="break-all">
                      {member.title && `${member.title} · `}
                      {member.tabName} · {agentName(member.provider)} ·{" "}
                      {member.model ?? "CLI default model"}
                      {member.role && ` · ${member.role}`}
                      {member.task !== undefined && ` · task ${member.task}`}
                    </strong>
                    <Show when={session.reviewed()[i()]?.command}>
                      <code class="break-all text-koma-dim">
                        {session.reviewed()[i()]?.command}
                      </code>
                    </Show>
                    <Show when={session.reviewed()[i()]?.conversation}>
                      {(conversation) => (
                        <p class="break-words">
                          {conversation() === "continues"
                            ? `Continues the old conversation of ${session.reviewed()[i()]?.previous}. If ${session.reviewed()[i()]?.previous} is still running, approving ends it first.`
                            : "Starts a new conversation. The worker does not remember the earlier task."}
                        </p>
                      )}
                    </Show>
                    <Show when={session.reviewed()[i()]?.tools === true}>
                      <p class="min-w-0 break-words text-koma-dim">
                        {TOOLS_NOTICE}
                      </p>
                    </Show>
                    <pre class="whitespace-pre-wrap break-all">
                      {member.brief}
                    </pre>
                  </section>
                )}
              </For>
              <For each={session.briefs()}>
                {(brief, i) => (
                  <details class="w-full">
                    <summary>
                      Instructions · {session.draft()[i()].tabName}
                    </summary>
                    <pre class="whitespace-pre-wrap break-all">{brief}</pre>
                  </details>
                )}
              </For>
              <Button
                size="sm"
                disabled={session.busy()}
                onClick={() => void session.approveDraft()}
              >
                Approve {session.workers(session.draft().length)}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={session.busy()}
                onClick={() => void session.cancelDraft()}
              >
                Cancel
              </Button>
              <Show when={session.error()}>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={session.busy()}
                  onClick={() => session.editDraftReview()}
                >
                  Edit draft
                </Button>
              </Show>
            </div>
          )}
        </Show>
      </div>
    </Show>
  );
}
