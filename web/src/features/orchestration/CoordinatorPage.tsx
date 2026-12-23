import { agentSettings, enabledAgentProfiles } from "@/features/agents";
import { Button } from "@/ui/button";
import { Icon } from "@/ui/Icon";
import { MenuItem } from "@/ui/menu-items";
import { DropdownMenu } from "@/ui/menu-popup";
import { MoreHorizontalIcon } from "@hugeicons/core-free-icons";
import { createSignal, Show } from "solid-js";
import { PasteText, pasteHint } from "./PasteText";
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

export function StartWorkerRow(props: { session: WorkerSession }) {
  return (
    <div class="flex min-w-0 flex-wrap items-center gap-2">
      <span class="min-w-0 flex-1">Start a worker without the coordinator</span>
      <Button
        size="sm"
        variant="outline"
        disabled={props.session.busy()}
        onClick={() => props.session.setFormOpen(true)}
      >
        Start...
      </Button>
    </div>
  );
}

export function CoordinatorRow(props: {
  session: WorkerSession;
  /** The start text beside this row has its own button that opens the tab. */
  pasting?: boolean;
}) {
  const session = props.session;
  const now = createMinuteClock();
  const [confirm, setConfirm] = createSignal<"stop" | "replace">();
  const state = () => session.catalog()?.coordinatorState;
  const legacy = () => !state() && session.catalog()?.coordinator !== undefined;
  const live = () => (state() ? state()!.state === "running" : legacy());
  const name = () =>
    state()?.name ?? session.catalog()?.coordinatorName ?? "coordinator";
  const time = () => {
    const startedAt = state()?.startedAt;
    if (!startedAt) return "";
    return formatTaskTime(startedAt, now(), state()?.state === "running");
  };
  const line = () => {
    if (!state()) {
      const named = session.catalog()?.coordinatorName;
      return named ? `Coordinator · ${named}` : "";
    }
    return [name(), state()!.state, time()].filter(Boolean).join(" · ");
  };
  const profiles = () => enabledAgentProfiles(agentSettings());
  const targetProvider = () =>
    state()?.provider ??
    session.catalog()?.lastProvider ??
    profiles()[0]?.id ??
    "";
  const targetCommand = () =>
    agentCommandFor(profiles().find((agent) => agent.id === targetProvider()));
  const canStop = () => state()?.canStop === true;
  const canResume = () =>
    state()?.state === "ended" && state()?.canResume === true;
  const tabId = () => state()?.tabId;

  return (
    <div class="flex min-w-0 flex-col gap-2">
      <div class="flex min-w-0 items-center gap-2">
        <span class="min-w-0 flex-1 truncate" title={line()}>
          {line()}
        </span>
        <Show when={live() && tabId() !== undefined && !props.pasting}>
          <Button
            variant="outline"
            disabled={session.busy()}
            onClick={() => {
              const id = tabId();
              if (id !== undefined) session.focus(id);
            }}
          >
            Open tab
          </Button>
        </Show>
        <Show when={canResume()}>
          <Button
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
        <Show when={live()}>
          <DropdownMenu
            label="More: coordinator"
            align="end"
            trigger={({ id, triggerId, open, toggle, onKeyDown }) => (
              <Button
                id={triggerId}
                variant="ghost"
                size="icon-sm"
                aria-haspopup="menu"
                aria-expanded={open() ? "true" : "false"}
                aria-controls={open() ? id : undefined}
                aria-label="More: coordinator"
                disabled={session.busy()}
                onClick={toggle}
                onKeyDown={onKeyDown}
              >
                <Icon icon={MoreHorizontalIcon} size={16} strokeWidth={1.5} />
              </Button>
            )}
          >
            {() => (
              <>
                <MenuItem
                  class="min-h-7 py-0 text-xs"
                  disabled={!canStop()}
                  onSelect={() => setConfirm("stop")}
                >
                  Stop...
                </MenuItem>
                <MenuItem
                  class="min-h-7 py-0 text-xs"
                  disabled={!canStop()}
                  onSelect={() => setConfirm("replace")}
                >
                  Replace...
                </MenuItem>
                <MenuItem
                  class="min-h-7 py-0 text-xs"
                  onSelect={() =>
                    void session.act({ kind: "bindCoordinator", pane: null })
                  }
                >
                  Unbind
                </MenuItem>
              </>
            )}
          </DropdownMenu>
        </Show>
      </div>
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
              variant="destructive"
              disabled={session.busy() || tabId() === undefined}
              onClick={() => {
                const id = tabId();
                setConfirm(undefined);
                if (id !== undefined) void session.stopCoordinator(id);
              }}
            >
              Confirm stop
            </Button>
            <Button
              variant="outline"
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
              variant="destructive"
              disabled={session.busy() || tabId() === undefined}
              onClick={() => {
                const id = tabId();
                setConfirm(undefined);
                if (id !== undefined)
                  void session.replaceCoordinator(
                    id,
                    targetProvider(),
                    targetCommand(),
                  );
              }}
            >
              Confirm replace
            </Button>
            <Button
              variant="outline"
              disabled={session.busy()}
              onClick={() => setConfirm(undefined)}
            >
              Cancel
            </Button>
          </div>
        </div>
      </Show>
    </div>
  );
}

export default function CoordinatorPage(props: { session: WorkerSession }) {
  const session = props.session;
  const state = () => session.catalog()?.coordinatorState;
  const pasteLine = () => pasteStateLine(state()?.pasteState);
  const typing = () => state()?.pasteState === "typing";
  const pasteTab = () =>
    state()?.state === "running" ? state()?.tabId : undefined;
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
      <CoordinatorRow
        session={session}
        pasting={!!state()?.paste && !typing() && pasteTab() !== undefined}
      />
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
      <Show when={pasteLine() || state()?.paste}>
        <div class="flex min-w-0 flex-col items-start gap-1">
          <Show
            when={pasteLine()}
            fallback={
              <p class="break-words text-koma-dim">
                {pasteHint(state()?.name ?? "coordinator", "start text")}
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
          <Show when={state()?.paste}>
            {(paste) => (
              <PasteText
                text={paste()}
                tabId={pasteTab()}
                focus={session.focus}
                typing={typing()}
              />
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
          class="cursor-pointer text-[11px] font-semibold text-koma-dim"
          onClick={() => void session.loadConfig()}
        >
          Advanced
        </summary>
        <div class="flex min-w-0 flex-col gap-2 pt-2">
          <label class="flex min-w-0 flex-col gap-1">
            Model
            <input
              aria-label="Coordinator model"
              class="min-w-0 border border-koma-border bg-koma-bg text-xs"
              value={configTeam()?.coordinator?.model ?? ""}
              disabled={session.busy() || session.catalog()?.canManage !== true}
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
              class="min-h-20 min-w-0 resize-y border border-koma-border bg-koma-bg text-xs"
              value={configTeam()?.coordinator?.instructions ?? ""}
              disabled={session.busy() || session.catalog()?.canManage !== true}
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
              <Button
                size="sm"
                variant="outline"
                disabled={session.busy() || session.activePane() === undefined}
                onClick={() => {
                  const pane = session.activePane();
                  if (pane !== undefined)
                    void session.act({ kind: "bindCoordinator", pane });
                }}
              >
                Use current terminal
              </Button>
            </div>
          </Show>
          <div class="flex min-w-0 flex-wrap items-center gap-2">
            <span class="min-w-0 flex-1">
              Roles, skills, models and shared text
            </span>
            <Button
              size="sm"
              variant="outline"
              disabled={session.busy() || session.catalog()?.canManage !== true}
              onClick={() => void session.act({ kind: "settings" })}
            >
              Edit
            </Button>
          </div>
          <div class="flex min-w-0 items-center gap-2">
            <span class="min-w-0 flex-1">Agent commands (CLI and MCP)</span>
            <span class={mcpOn() ? "text-koma-accent" : "text-koma-dim"}>
              {mcpOn() ? "On" : "Off"}
            </span>
          </div>
          <StartWorkerRow session={session} />
        </div>
      </details>
    </section>
  );
}
