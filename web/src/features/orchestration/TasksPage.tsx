import { agentSettings, enabledAgentProfiles } from "@/features/agents";
import { Button } from "@/ui/button";
import { createSignal, For, Loading, lazy, Show } from "solid-js";
import AgentSelect, { agentName } from "./AgentSelect";
import TaskRow, {
  AllowedNotice,
  coordinatorReachNotice,
  createMinuteClock,
  finishedTask,
  formatTaskTime,
  isTypingPaste,
  runTask,
  type TaskRowData,
  TOOLS_NOTICE,
} from "./TaskRow";
import type { Member, WorkerSession } from "./WorkerPanel";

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

export default function TasksPage(props: { session: WorkerSession }) {
  const session = props.session;
  const now = createMinuteClock();
  const [newTaskOpen, setNewTaskOpen] = createSignal(false);
  const [taskText, setTaskText] = createSignal("");
  const [continueLabel, setContinueLabel] = createSignal<string>();
  const [showTrees, setShowTrees] = createSignal(false);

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
    if (state) {
      const parts = [state.name ?? "coordinator"];
      if (state.provider) parts.push(agentName(state.provider));
      return parts.join(" · ");
    }
    if (session.catalog()?.coordinatorName)
      return `Coordinator · ${session.catalog()?.coordinatorName}`;
    return "";
  };
  const coordinatorTime = () => {
    const state = coordinatorState();
    if (!state?.startedAt) return "";
    return formatTaskTime(state.startedAt, now(), state.state === "running");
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

  const frozen = () => session.busy() || !!session.approval();

  function continueTask(item: TaskRowData) {
    const provider =
      item.provider ?? enabledAgentProfiles(agentSettings())[0]?.id ?? "claude";
    setContinueLabel(item.title?.trim() || item.tabName);
    session.startDraft([
      {
        provider,
        model: item.model,
        role: item.role ?? undefined,
        title: item.title,
        origin: item.id,
        tabName: item.tabName || "worker-1",
        brief: "",
      },
    ]);
    setNewTaskOpen(false);
  }

  const roleValue = (member: Member, i: number) => (
    <select
      aria-label={`Worker ${i + 1} role`}
      class="min-w-0 border border-koma-border bg-koma-bg p-2 text-xs"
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
    <section aria-label="Tasks" class="flex min-w-0 flex-col gap-3">
      <Show when={coordinatorLine()}>
        <div class="flex min-w-0 flex-wrap items-center gap-2">
          <span class="min-w-0 flex-1 truncate" title={coordinatorLine()}>
            {coordinatorLine()}
          </span>
          <Show when={coordinatorTime()}>
            <span class="shrink-0 text-koma-dim">{coordinatorTime()}</span>
          </Show>
          <Show when={session.catalog()?.approval === "always"}>
            <span class="shrink-0 text-koma-dim">Always allow</span>
          </Show>
          <Show
            when={
              liveCoordinator() &&
              coordinatorState()?.tabId !== undefined &&
              coordinatorState()?.tabId !== null
            }
          >
            <Button
              size="sm"
              variant="outline"
              class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
              onClick={() => {
                const tabId = coordinatorState()?.tabId;
                if (tabId !== undefined) session.focus(tabId);
              }}
            >
              Open tab
            </Button>
          </Show>
        </div>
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

      <Show when={needs().length > 0}>
        <section aria-label="Needs you" class="flex min-w-0 flex-col gap-1">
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
                class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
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

      <Show when={canStart()}>
        <div class="flex min-w-0 flex-col gap-2 border-t border-koma-border pt-2">
          <Show when={!session.formOpen()}>
            <Button
              size="sm"
              variant="outline"
              class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
              disabled={session.busy()}
              onClick={() => setNewTaskOpen((value) => !value)}
            >
              New task
            </Button>
          </Show>
          <Show when={newTaskOpen() && !session.formOpen()}>
            <label class="flex min-w-0 flex-col gap-1">
              Task for {coordinatorName()}
              <textarea
                aria-label="New task text"
                class="min-h-16 min-w-0 resize-y border border-koma-border bg-koma-bg p-2 text-xs"
                value={taskText()}
                onInput={(e) => setTaskText(e.currentTarget.value)}
              />
            </label>
            <Show
              when={
                liveCoordinator() &&
                coordinatorState()?.tabId !== undefined &&
                coordinatorState()?.tabId !== null
              }
            >
              <Button
                size="sm"
                class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                disabled={
                  session.busy() || !session.insert || !taskText().trim()
                }
                onClick={() => {
                  const tabId = coordinatorState()?.tabId;
                  if (tabId !== undefined) session.insert?.(tabId, taskText());
                }}
              >
                Paste into {coordinatorName()}
              </Button>
              <p class="break-words text-koma-dim">
                Press Enter there to send it.
              </p>
            </Show>
            <Button
              size="sm"
              variant="outline"
              class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
              disabled={session.busy()}
              onClick={() => {
                setNewTaskOpen(false);
                setContinueLabel(undefined);
                session.setFormOpen(true);
              }}
            >
              Start a worker myself
            </Button>
          </Show>

          <Show when={session.formOpen()}>
            <div class="flex min-w-0 flex-col gap-3 pt-2">
              <p class="break-words text-koma-dim">
                Coordinator stays in focus. 1–3 CLI workers open in background
                tabs. Keep secrets out of briefs.
              </p>
              <For each={session.draft()} keyed={false}>
                {(member, i) => (
                  <div class="flex min-w-0 flex-col gap-2 border-t border-koma-border pt-2">
                    <Show when={member().origin}>
                      <p class="break-words text-koma-dim">
                        Continues {continueLabel() ?? member().origin}
                      </p>
                    </Show>
                    <label class="flex min-w-0 flex-col gap-1">
                      Title (optional)
                      <input
                        aria-label={`Worker ${i + 1} title`}
                        class="min-w-0 border border-koma-border bg-koma-bg p-2 text-xs"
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
                          class="min-w-0 border border-koma-border bg-koma-bg p-2 text-xs"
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
                          onChange={(provider) =>
                            session.update(i, { provider })
                          }
                        />
                      </label>
                      <Show when={session.draft().length > 1}>
                        <Button
                          size="sm"
                          variant="outline"
                          class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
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
                        class="min-w-0 border border-koma-border bg-koma-bg p-2 text-xs"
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
                                      checked={
                                        member()[field]?.includes(id) ?? false
                                      }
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
                        class="min-h-20 min-w-0 resize-y border border-koma-border bg-koma-bg p-2 text-xs"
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
                  class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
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
                      class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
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
                        class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                        disabled={frozen()}
                        onClick={() => session.discard()}
                      >
                        Confirm discard
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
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
                  A model name has up to 64 letters, digits or . _ : / [ ] - and
                  does not start with a dash.
                </p>
              </Show>
              <Show when={!session.approval()}>
                <Button
                  size="sm"
                  class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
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
            </div>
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
                  class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                  disabled={session.busy()}
                  onClick={() => void session.approveDraft()}
                >
                  Approve {session.workers(session.draft().length)}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                  disabled={session.busy()}
                  onClick={() => void session.cancelDraft()}
                >
                  Cancel
                </Button>
                <Show when={session.error()}>
                  <Button
                    size="sm"
                    variant="ghost"
                    class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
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
            <summary class="pointer-coarse:min-h-11">
              Isolated Git worktrees
            </summary>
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
