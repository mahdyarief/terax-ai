import { agentSettings, enabledAgentProfiles } from "@/features/agents";
import { Button } from "@/ui/button";
import { CopyButton } from "@/ui/copy-button";
import { createSignal, Show } from "solid-js";
import { agentName } from "./AgentSelect";
import { ApprovalMode, agentCommandFor } from "./StartCoordinator";
import {
  AllowedNotice,
  coordinatorReachNotice,
  createMinuteClock,
  formatTaskTime,
  pasteStateLine,
} from "./TaskRow";
import { cloneTeam } from "./TeamSettings";
import type { WorkerSession } from "./WorkerPanel";

const DONE_RUNS = new Set([
  "done",
  "failed",
  "stopped",
  "ended",
  "unknown",
  "complete",
]);

export default function CoordinatorPage(props: { session: WorkerSession }) {
  const session = props.session;
  const now = createMinuteClock();
  const [confirm, setConfirm] = createSignal<"stop" | "replace">();
  const state = () => session.catalog()?.coordinatorState;
  const legacy = () => !state() && session.catalog()?.coordinator !== undefined;
  const live = () => (state() ? state()!.state === "running" : legacy());
  const name = () =>
    state()?.name ?? session.catalog()?.coordinatorName ?? "coordinator";
  const line = () => {
    if (!state()) return `Coordinator · ${name()}`;
    return [
      name(),
      state()?.provider ? agentName(state()!.provider ?? "") : "",
      state()?.state,
    ]
      .filter(Boolean)
      .join(" · ");
  };
  const time = () => {
    const startedAt = state()?.startedAt;
    if (!startedAt) return "";
    return formatTaskTime(startedAt, now(), state()?.state === "running");
  };
  const profiles = () => enabledAgentProfiles(agentSettings());
  const targetProvider = () =>
    state()?.provider ??
    session.catalog()?.lastProvider ??
    profiles()[0]?.id ??
    "";
  const targetCommand = () =>
    agentCommandFor(profiles().find((agent) => agent.id === targetProvider()));
  const canManage = () => session.catalog()?.canManage === true;
  const pasteLine = () => pasteStateLine(state()?.pasteState);
  const reachText = () => coordinatorReachNotice(state());
  const configTeam = () => session.config() ?? session.catalog()?.team;
  const mcpOn = () => configTeam()?.mcp ?? session.catalog()?.mcp === true;
  const stillRunning = () =>
    session.runs().some((run) => !DONE_RUNS.has(run.status));

  async function saveCoordinator(
    patch: { provider?: string; model?: string; instructions?: string },
    mcp?: boolean,
  ) {
    const base = configTeam();
    if (!base) {
      void session.loadConfig();
      return;
    }
    const next = cloneTeam(base);
    next.coordinator = { ...(next.coordinator ?? {}), ...patch };
    if (patch.model === "") next.coordinator.model = undefined;
    if (mcp !== undefined) next.mcp = mcp;
    try {
      await session.saveConfigTeam(next);
    } catch {}
  }

  return (
    <section aria-label="Coordinator" class="flex min-w-0 flex-col gap-2">
      <ApprovalMode
        approval={session.catalog()?.approval}
        canSetApproval={session.catalog()?.canSetApproval}
        onChange={session.changeApproval}
      />
      <div class="flex min-w-0 flex-wrap items-center gap-2">
        <span class="min-w-0 flex-1 truncate" title={line()}>
          {line()}
        </span>
        <Show when={time()}>
          <span class="shrink-0 text-koma-dim">{time()}</span>
        </Show>
      </div>
      <div class="flex min-w-0 flex-wrap items-center gap-2">
        <Show when={live() && state()?.tabId !== undefined}>
          <Button
            size="sm"
            variant="outline"
            class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
            disabled={session.busy()}
            onClick={() => {
              const tabId = state()?.tabId;
              if (tabId !== undefined) session.focus(tabId);
            }}
          >
            Open tab
          </Button>
        </Show>
        <Show when={live() && state()?.canStop === true}>
          <Button
            size="sm"
            variant="outline"
            class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
            disabled={session.busy()}
            onClick={() => setConfirm("stop")}
          >
            Stop
          </Button>
          <Button
            size="sm"
            variant="outline"
            class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
            disabled={session.busy()}
            onClick={() => setConfirm("replace")}
          >
            Replace
          </Button>
        </Show>
        <Show when={live() && state()?.canStop !== true}>
          <Button
            size="sm"
            variant="outline"
            class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
            disabled={session.busy()}
            onClick={() =>
              void session.act({ kind: "bindCoordinator", pane: null })
            }
          >
            Unbind coordinator
          </Button>
        </Show>
        <Show when={state()?.state === "ended" && state()?.canResume === true}>
          <Button
            size="sm"
            class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
            disabled={session.busy() || !targetProvider()}
            onClick={() =>
              void session.startCoordinator(
                targetProvider(),
                targetCommand(),
                true,
              )
            }
          >
            Resume
          </Button>
        </Show>
      </div>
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
      <Show
        when={
          state()?.state === "ended" &&
          state()?.canResume === true &&
          stillRunning()
        }
      >
        <p class="break-words text-koma-dim">
          Workers still running from before are not picked up again and stay in
          Tasks.
        </p>
      </Show>
      <Show when={confirm() === "stop"}>
        <div
          role="group"
          aria-label="Confirm stop coordinator"
          class="flex flex-col gap-1 border-l-2 border-destructive pl-2 text-xs"
        >
          <p class="break-words">
            Stop {name()}? Running workers keep running and you control them.
          </p>
          <div class="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="destructive"
              class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
              disabled={session.busy() || state()?.tabId === undefined}
              onClick={() => {
                const tabId = state()?.tabId;
                setConfirm(undefined);
                if (tabId !== undefined) void session.stopCoordinator(tabId);
              }}
            >
              Confirm stop
            </Button>
            <Button
              size="sm"
              variant="outline"
              class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
              disabled={session.busy()}
              onClick={() => setConfirm(undefined)}
            >
              Cancel
            </Button>
          </div>
        </div>
      </Show>
      <Show when={confirm() === "replace"}>
        <div
          role="group"
          aria-label="Confirm replace coordinator"
          class="flex flex-col gap-1 border-l-2 border-destructive pl-2 text-xs"
        >
          <p class="break-words">
            Replace {name()}? Running workers keep running and you control them.
          </p>
          <div class="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="destructive"
              class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
              disabled={session.busy() || state()?.tabId === undefined}
              onClick={() => {
                const tabId = state()?.tabId;
                setConfirm(undefined);
                if (tabId !== undefined)
                  void session.replaceCoordinator(
                    tabId,
                    targetProvider(),
                    targetCommand(),
                  );
              }}
            >
              Confirm replace
            </Button>
            <Button
              size="sm"
              variant="outline"
              class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
              disabled={session.busy()}
              onClick={() => setConfirm(undefined)}
            >
              Cancel
            </Button>
          </div>
        </div>
      </Show>
      <Show when={pasteLine() || state()?.paste}>
        <div class="flex min-w-0 flex-col items-start gap-1">
          <Show when={pasteLine()}>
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
          <Show when={state()?.paste}>
            {(paste) => (
              <>
                <pre class="max-h-40 w-full select-text overflow-auto whitespace-pre-wrap break-all">
                  {paste()}
                </pre>
                <div class="pointer-coarse:[&_button]:min-h-11 pointer-coarse:[&_button]:min-w-11">
                  <CopyButton text={paste()} label="Copy start text" />
                </div>
              </>
            )}
          </Show>
        </div>
      </Show>
      <AllowedNotice
        allowed={session.catalog()?.allowed}
        canAllow={session.catalog()?.canAllow}
        disabled={session.busy()}
        onEnd={() => void session.endAllow()}
      />
      <details
        class="min-w-0"
        onToggle={(e) => {
          if (e.currentTarget.open) void session.loadConfig();
        }}
      >
        <summary
          class="cursor-pointer text-[11px] font-semibold text-koma-dim pointer-coarse:min-h-11"
          onClick={() => void session.loadConfig()}
        >
          Advanced
        </summary>
        <div class="flex min-w-0 flex-col gap-2 pt-2">
          <label class="flex min-w-0 flex-col gap-1">
            Model
            <input
              aria-label="Coordinator model"
              class="min-w-0 border border-koma-border bg-koma-bg p-2 text-xs"
              value={configTeam()?.coordinator?.model ?? ""}
              disabled={session.busy() || !canManage()}
              onChange={(e) =>
                void saveCoordinator({
                  model: e.currentTarget.value || undefined,
                })
              }
            />
          </label>
          <label class="flex min-w-0 flex-col gap-1">
            Start text
            <textarea
              aria-label="Start text"
              class="min-h-20 min-w-0 resize-y border border-koma-border bg-koma-bg p-2 text-xs"
              value={configTeam()?.coordinator?.instructions ?? ""}
              disabled={session.busy() || !canManage()}
              onChange={(e) =>
                void saveCoordinator({ instructions: e.currentTarget.value })
              }
            />
          </label>
          <Show
            when={
              session.catalog()?.canManage && session.catalog()?.mcp !== false
            }
          >
            <div class="flex min-w-0 flex-wrap items-center gap-2">
              <span class="min-w-0 flex-1 truncate">
                Use the current terminal instead
              </span>
              <Button
                size="sm"
                variant="outline"
                class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                disabled={session.busy() || session.activePane() === undefined}
                onClick={() => {
                  const pane = session.activePane();
                  if (pane !== undefined)
                    void session.act({ kind: "bindCoordinator", pane });
                }}
              >
                Bind current terminal
              </Button>
            </div>
          </Show>
          <div class="flex min-w-0 items-center gap-2">
            <span class="min-w-0 flex-1 truncate">
              Agent commands (CLI and MCP)
            </span>
            <span class={mcpOn() ? "text-koma-accent" : "text-koma-dim"}>
              {mcpOn() ? "On" : "Off"}
            </span>
          </div>
          <div class="flex min-w-0 flex-wrap items-center gap-2">
            <span class="min-w-0 flex-1 truncate">
              Roles, skills, models, shared text
            </span>
            <Button
              size="sm"
              variant="outline"
              class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
              disabled={session.busy() || !canManage()}
              onClick={() => void session.act({ kind: "settings" })}
            >
              Team settings
            </Button>
          </div>
        </div>
      </details>
    </section>
  );
}
