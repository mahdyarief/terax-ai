import { Button } from "@/ui/button";
import { CopyButton } from "@/ui/copy-button";
import { createSignal, onCleanup, Show } from "solid-js";
import { agentName } from "./AgentSelect";
import WorkerHandoff from "./WorkerHandoff";
import type {
  Allowed,
  CoordinatorState,
  FinishedTask,
  PasteState,
  Reach,
  Run,
  WorkerMessage,
  WorkerSession,
} from "./WorkerPanel";

export type TaskRowData = {
  kind: "run" | "finished";
  id: string;
  title?: string;
  tabName: string;
  provider?: string;
  model?: string;
  role?: string | null;
  state: string;
  pasteState?: PasteState;
  report?: string;
  artifact?: string;
  startedAt?: number;
  updatedAt?: number;
  endedAt?: number;
  tabId?: number;
  brief?: string;
  messages?: WorkerMessage[];
  revision?: number;
  canTakeover?: boolean;
  canReturn?: boolean;
  canStop?: boolean;
  canSend?: boolean;
  complete?: boolean;
  run?: Run;
  reach?: Reach;
};

export function runTask(run: Run): TaskRowData {
  return {
    kind: "run",
    id: run.runId,
    title: run.title,
    tabName: run.tabName,
    provider: run.provider,
    model: run.model,
    role: run.role,
    state: run.status,
    pasteState: run.pasteState,
    report: run.report,
    artifact: run.artifact,
    startedAt: run.startedAt ?? run.updatedAt,
    updatedAt: run.updatedAt,
    tabId: run.tabId,
    brief: run.brief,
    messages: run.messages,
    revision: run.revision,
    canTakeover: run.canTakeover,
    canReturn: run.canReturn,
    canStop: run.canStop,
    canSend: run.canSend,
    complete: run.complete,
    reach: run.reach,
    run,
  };
}

export function finishedTask(task: FinishedTask): TaskRowData {
  const name = task.tabName ?? task.title ?? task.taskId;
  return {
    kind: "finished",
    id: task.taskId,
    title: task.title,
    tabName: name,
    provider: task.provider,
    model: task.model,
    role: task.role,
    state: task.state,
    report: task.report,
    artifact: task.artifact,
    startedAt: task.startedAt,
    endedAt: task.endedAt,
    reach: task.reach,
  };
}

export const TAKEN_OVER_NOTICE =
  "This agent was not started by Terax. If its requests do not arrive, start a new coordinator here.";
export const MISSING_NOTICE =
  "This agent has not connected to Terax. Answer any question in its terminal, or stop it and start it again here.";
export const TOOLS_NOTICE =
  "Terax also gives this agent its own tools for agents and tasks.";

export function reachNotice(
  reach: Reach | undefined,
  name: string,
  takenOver = false,
): string | undefined {
  if (reach === "missing")
    return takenOver ? TAKEN_OVER_NOTICE : MISSING_NOTICE;
  if (reach === "stopped_early")
    return `${name} stopped right after it started. Its terminal shows why; an update may help.`;
  return undefined;
}

export function coordinatorReachNotice(
  state: CoordinatorState | undefined,
): string | undefined {
  if (!state) return undefined;
  const name = state.provider
    ? agentName(state.provider)
    : (state.name ?? "coordinator");
  return reachNotice(state.reach, name, state.byHand === true);
}

export const PASTE_STATE_TEXT: Record<PasteState, string> = {
  typing: "Terax is giving this agent its task. Do not type there yet.",
  not_ready:
    "The agent was not ready for text in time. Copy the task and paste it.",
  question:
    "The agent seems to ask something first. Answer it, then paste the task.",
  typed:
    "You typed in this terminal, so Terax stopped. Paste the task when you are ready.",
  pasted:
    "The task may already be in the terminal. Check it there, then press Enter.",
};

export function pasteStateLine(
  state: PasteState | string | undefined,
): string | undefined {
  return typeof state === "string" && state in PASTE_STATE_TEXT
    ? PASTE_STATE_TEXT[state as PasteState]
    : undefined;
}

export function isTypingPaste(run: {
  status: string;
  pasteState?: string;
}): boolean {
  return run.status === "waiting_paste" && run.pasteState === "typing";
}

export function createMinuteClock() {
  const [now, setNow] = createSignal(Date.now());
  const timer = setInterval(() => setNow(Date.now()), 60_000);
  onCleanup(() => clearInterval(timer));
  return now;
}

export function formatTaskTime(
  timestamp: number | undefined,
  now: number,
  active: boolean,
) {
  if (timestamp === undefined) return "";
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return active ? `${minutes} min` : `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return active ? `${hours} h` : `${hours} h ago`;
  const days = Math.floor(hours / 24);
  if (!active && days === 1) return "yesterday";
  return active ? `${days} d` : `${days} d ago`;
}

function providerNames(providers: string[]) {
  const names = providers.map(agentName);
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function AllowedNotice(props: {
  allowed?: Allowed;
  canAllow?: boolean;
  onEnd: () => void;
  disabled?: boolean;
}) {
  return (
    <Show when={props.allowed}>
      {(allowed) => (
        <div class="flex min-w-0 flex-wrap items-center gap-2 text-xs">
          <span class="min-w-0 break-words text-koma-dim">
            Allowed for this session: {providerNames(allowed().providers ?? [])}
            , {allowed().atOnce} at once, {allowed().used} of {allowed().total}{" "}
            used.
          </span>
          <Show when={props.canAllow !== false}>
            <Button
              size="sm"
              variant="outline"
              class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
              disabled={props.disabled}
              onClick={props.onEnd}
            >
              End
            </Button>
          </Show>
        </div>
      )}
    </Show>
  );
}

const DONE_STATES = new Set([
  "done",
  "failed",
  "stopped",
  "ended",
  "unknown",
  "complete",
]);

export default function TaskRow(props: {
  item: TaskRowData;
  session: WorkerSession;
  now?: number | (() => number);
  onContinue?: (item: TaskRowData) => void;
}) {
  const session = props.session;
  const [open, setOpen] = createSignal(false);
  const [ownNow, setOwnNow] = createSignal(Date.now());
  if (props.now === undefined) {
    const timer = setInterval(() => setOwnNow(Date.now()), 60_000);
    onCleanup(() => clearInterval(timer));
  }
  const now = () =>
    typeof props.now === "function" ? props.now() : (props.now ?? ownNow());
  const item = () => props.item;
  const title = () => item().title?.trim() || item().tabName || item().id;
  const active = () => item().kind === "run" && !DONE_STATES.has(item().state);
  const time = () =>
    formatTaskTime(
      item().kind === "finished"
        ? (item().endedAt ?? item().startedAt)
        : (item().startedAt ?? item().updatedAt),
      now(),
      active(),
    );
  const meta = () => {
    const parts: string[] = [];
    const titleText = item().title?.trim();
    if (titleText) parts.push(item().tabName);
    const provider = item().provider;
    const model = item().model;
    const role = item().role;
    if (provider) parts.push(agentName(provider));
    if (model) parts.push(model);
    if (role) parts.push(role);
    const at = time();
    if (at) parts.push(at);
    return parts.join(" · ");
  };
  const disabled = () => session.busy();
  const stop = () => {
    const run = item().run;
    if (!run) return;
    session.setConfirmStop({
      runId: run.runId,
      tabName: run.tabName,
      provider: run.provider,
      revision: run.revision,
    });
  };
  const move = (kind: "takeover" | "returnRun") => {
    const run = item().run;
    if (!run) return;
    void session.act({
      kind,
      runId: run.runId,
      revision: run.revision,
    });
  };
  const buttonClass = "pointer-coarse:min-h-11 pointer-coarse:min-w-11";
  const pasteLine = () => pasteStateLine(item().pasteState);
  const reachText = () => {
    const provider = item().provider;
    return reachNotice(
      item().reach,
      provider ? agentName(provider) : item().tabName,
    );
  };
  const typingPaste = () =>
    isTypingPaste({ status: item().state, pasteState: item().pasteState });
  return (
    <article class="flex min-w-0 flex-col gap-1 border-b border-koma-border pb-2">
      <div class="flex min-w-0 items-start gap-2">
        <button
          type="button"
          class="flex min-w-0 flex-1 flex-col items-start gap-1 text-left pointer-coarse:min-h-11"
          aria-expanded={open() ? "true" : "false"}
          onClick={() => setOpen(!open())}
        >
          <strong class="w-full truncate" title={title()}>
            {title()}
          </strong>
          <span class="w-full truncate text-koma-dim" title={meta()}>
            {meta()}
          </span>
        </button>
        <div class="flex shrink-0 flex-wrap items-center gap-1">
          <Show when={item().canTakeover}>
            <Button
              size="sm"
              variant="outline"
              class={buttonClass}
              disabled={disabled()}
              onClick={() => move("takeover")}
            >
              Take over
            </Button>
          </Show>
          <Show when={item().canReturn}>
            <Button
              size="sm"
              variant="outline"
              class={buttonClass}
              disabled={disabled()}
              aria-label={`Return to coordinator: ${item().tabName}`}
              onClick={() => move("returnRun")}
            >
              Return to coordinator
            </Button>
          </Show>
          <Show when={item().canStop}>
            <Button
              size="sm"
              variant="outline"
              class={buttonClass}
              disabled={disabled()}
              aria-label={`Stop ${item().tabName}`}
              onClick={stop}
            >
              Stop
            </Button>
          </Show>
        </div>
      </div>
      <Show when={item().state === "question"}>
        <p class="whitespace-pre-wrap break-words text-amber-600 dark:text-amber-400">
          Question: {item().report ?? "Needs your answer"}
        </p>
      </Show>
      <Show when={item().state === "failed"}>
        <p class="flex min-w-0 flex-wrap items-baseline gap-1">
          <span class="text-destructive">Failed.</span>
          <span class="min-w-0 break-words text-koma-dim">
            {item().report ?? ""}
          </span>
        </p>
      </Show>
      <Show when={item().kind === "finished" && item().state === "done"}>
        <p class="flex min-w-0 flex-wrap items-baseline gap-1">
          <span class="text-koma-accent">Done.</span>
          <span class="min-w-0 break-words text-koma-dim">
            {item().report ?? ""}
          </span>
        </p>
      </Show>
      <Show when={item().kind === "finished" && item().state === "stopped"}>
        <p class="flex min-w-0 flex-wrap items-baseline gap-1">
          <span class="text-koma-dim">Stopped.</span>
          <span class="min-w-0 break-words text-koma-dim">
            {item().report ?? ""}
          </span>
        </p>
      </Show>
      <Show
        when={
          item().kind === "finished" &&
          (item().state === "ended" || item().state === "unknown")
        }
      >
        <p class="break-words text-koma-dim">
          Ended with Terax, result unknown
        </p>
      </Show>
      <Show
        when={
          item().kind === "run" &&
          item().state !== "question" &&
          item().state !== "failed" &&
          item().report
        }
      >
        <p class="break-words text-koma-dim">{item().report}</p>
      </Show>
      <Show
        when={item().state === "waiting_paste" && (pasteLine() || item().brief)}
      >
        <div class="flex min-w-0 flex-col items-start gap-1">
          <Show
            when={pasteLine()}
            fallback={
              <p class="break-words text-koma-dim">
                Copy the brief and paste it into this worker's terminal.
              </p>
            }
          >
            {(line) => (
              <p
                role="status"
                aria-live="polite"
                class="break-words text-koma-dim"
              >
                {line()}
              </p>
            )}
          </Show>
          <Show when={item().brief}>
            {(brief) => (
              <>
                <pre class="max-h-40 w-full select-text overflow-auto whitespace-pre-wrap break-all">
                  {brief()}
                </pre>
                <Show when={!typingPaste()}>
                  <div class="flex flex-wrap gap-2">
                    <div class="pointer-coarse:[&_button]:min-h-11 pointer-coarse:[&_button]:min-w-11">
                      <CopyButton text={brief()} label="Copy brief" />
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      class={buttonClass}
                      disabled={disabled()}
                      onClick={() => {
                        const run = item().run;
                        if (!run) return;
                        void session.act({
                          kind: "dismissBrief",
                          runId: run.runId,
                          revision: run.revision,
                        });
                      }}
                    >
                      {item().pasteState === "pasted"
                        ? "I sent it"
                        : "I pasted it"}
                    </Button>
                  </div>
                </Show>
              </>
            )}
          </Show>
        </div>
      </Show>
      <Show when={item().run && session.confirmStop()?.runId === item().id}>
        {(_same) => {
          const pending = () => session.confirmStop();
          return (
            <Show when={pending()}>
              {(stopInfo) => (
                <div
                  role="group"
                  aria-label={`Confirm stop ${stopInfo().tabName}`}
                  class="flex flex-col gap-1 border-l-2 border-destructive pl-2 text-xs"
                >
                  <p class="break-words">
                    Stop {stopInfo().tabName} ·{" "}
                    {stopInfo().provider
                      ? agentName(stopInfo().provider ?? "")
                      : "unknown agent"}
                    ? Stops the worker process and may lose unsaved work.
                  </p>
                  <div class="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="destructive"
                      class={buttonClass}
                      disabled={disabled()}
                      onClick={() => session.confirmStopRun()}
                    >
                      Confirm stop
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      class={buttonClass}
                      disabled={disabled()}
                      onClick={() => session.setConfirmStop(undefined)}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              )}
            </Show>
          );
        }}
      </Show>
      <div class="flex min-w-0 flex-wrap items-center gap-2">
        <Show when={item().kind === "run" && item().tabId !== undefined}>
          <Button
            size="sm"
            variant="outline"
            class={buttonClass}
            onClick={() => {
              const tabId = item().tabId;
              if (tabId !== undefined) session.focus(tabId);
            }}
          >
            Open tab
          </Button>
        </Show>
        <Show when={item().kind === "finished"}>
          <Button
            size="sm"
            variant="outline"
            class={buttonClass}
            aria-expanded={open() ? "true" : "false"}
            onClick={() => setOpen(!open())}
          >
            View result
          </Button>
        </Show>
        <Show
          when={
            (item().kind === "finished" ||
              (item().kind === "run" && item().state === "complete")) &&
            props.onContinue
          }
        >
          <Button
            size="sm"
            variant="outline"
            class={buttonClass}
            disabled={disabled()}
            onClick={() => props.onContinue?.(item())}
          >
            Continue
          </Button>
        </Show>
      </div>
      <Show when={open()}>
        <div class="flex min-w-0 flex-col gap-2 border-l-2 border-koma-border pl-2">
          <Show when={item().kind === "finished" && item().artifact}>
            {(path) => (
              <div class="flex min-w-0 flex-wrap items-center gap-2">
                <code class="min-w-0 break-all text-koma-dim">{path()}</code>
                <Show when={session.onOpenFile}>
                  <Button
                    size="sm"
                    variant="outline"
                    class={buttonClass}
                    aria-label={`Open artifact ${path()}`}
                    onClick={() => session.onOpenFile?.(path())}
                  >
                    Open file
                  </Button>
                </Show>
              </div>
            )}
          </Show>
          <Show when={item().run}>
            {(run) => (
              <WorkerHandoff
                scope={session.scope}
                run={run()}
                disabled={disabled()}
                send={session.send}
                onSnapshot={session.setRuns}
                onOpen={session.onOpenFile}
              />
            )}
          </Show>
        </div>
      </Show>
      <Show when={reachText()}>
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
    </article>
  );
}
