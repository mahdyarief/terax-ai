import { errorMessage } from "@/core/errorMessage";
import { agentSettings, enabledAgentProfiles } from "@/features/agents";
import { Button } from "@/ui/button";
import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import AgentSelect from "./AgentSelect";
import type { DetectedAgent } from "./WorkerPanel";

export function agentCommandFor(
  agent:
    | {
        id: string;
        command?: string;
        workspaceCommands?: Record<string, string>;
      }
    | undefined,
) {
  if (!agent) return "";
  return (
    (agent.workspaceCommands as Record<string, string> | undefined)?.local ??
    agent.command ??
    agent.id
  );
}

export function ApprovalMode(props: {
  approval?: string;
  canSetApproval?: boolean;
  onChange: (mode: "ask" | "always") => Promise<void>;
}): JSX.Element {
  const [pending, setPending] = createSignal(false);
  const [error, setError] = createSignal("");
  const [optimistic, setOptimistic] = createSignal<"ask" | "always">();
  const value = () =>
    optimistic() ?? (props.approval === "always" ? "always" : "ask");
  createEffect(
    () => props.approval,
    () => {
      setOptimistic(undefined);
    },
  );
  const readOnly = () => props.canSetApproval !== true;
  function change(next: "ask" | "always") {
    if (pending() || readOnly() || next === value()) return;
    const previous = value();
    setError("");
    setOptimistic(next);
    setPending(true);
    void (async () => {
      try {
        await props.onChange(next);
      } catch (e) {
        setOptimistic(previous);
        setError(errorMessage(e));
      } finally {
        setPending(false);
      }
    })();
  }
  return (
    <Show when={props.approval !== undefined}>
      <div class="flex min-w-0 flex-col gap-1">
        <label class="flex min-w-0 flex-col gap-1">
          Worker approval
          <select
            aria-label="Worker approval"
            class="min-w-0 max-w-full border border-koma-border bg-koma-bg p-2 text-xs pointer-coarse:min-h-11"
            value={value()}
            disabled={readOnly() || pending()}
            onChange={(e) =>
              change(e.currentTarget.value === "always" ? "always" : "ask")
            }
          >
            <option value="ask" selected={value() === "ask"}>
              Ask permission
            </option>
            <option value="always" selected={value() === "always"}>
              Always allow
            </option>
          </select>
        </label>
        <Show when={value() === "always"}>
          <p class="break-words text-koma-dim">
            Workers start without asking, at most 3 at once, at your cost.
          </p>
        </Show>
        <Show when={error()}>
          <p role="alert" class="select-text break-words text-destructive">
            {error()}
          </p>
        </Show>
      </div>
    </Show>
  );
}

export type StartCoordinatorProps = {
  agents?: DetectedAgent[];
  canStart?: boolean;
  canManage?: boolean;
  lastProvider?: string;
  busy?: boolean;
  start: (provider: string, command: string) => void | Promise<void>;
  adopt: (tabId: number, pane: number) => void | Promise<void>;
  approvalMode?: () => JSX.Element;
};

export default function StartCoordinator(props: StartCoordinatorProps) {
  const allowed = () => props.canStart ?? props.canManage ?? false;
  const profiles = createMemo(() => enabledAgentProfiles(agentSettings()));
  const [picked, setPicked] = createSignal<string>();
  const [starting, setStarting] = createSignal(false);
  const [adopting, setAdopting] = createSignal<number>();
  const [error, setError] = createSignal("");
  const selectedId = () => {
    const list = profiles();
    const pick = picked();
    if (pick && list.some((a) => a.id === pick)) return pick;
    const last = props.lastProvider;
    if (last && list.some((a) => a.id === last)) return last;
    return list[0]?.id ?? "";
  };
  const selected = () => profiles().find((agent) => agent.id === selectedId());
  const command = () => agentCommandFor(selected());
  const label = () => selected()?.label ?? selectedId();
  const frozen = () => props.busy || starting() || adopting() !== undefined;
  async function onStart() {
    if (frozen() || !selectedId()) return;
    setError("");
    setStarting(true);
    try {
      await props.start(selectedId(), command());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setStarting(false);
    }
  }
  async function onAdopt(tabId: number, pane: number) {
    if (frozen()) return;
    setError("");
    setAdopting(tabId);
    try {
      await props.adopt(tabId, pane);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setAdopting(undefined);
    }
  }
  return (
    <section
      aria-label="Start a coordinator"
      class="flex min-w-0 flex-col gap-2"
    >
      <p class="break-words text-koma-dim">
        Give a job to one agent. It splits the job, other agents do the parts in
        their own tabs, and you approve each group.
      </p>
      <Show
        when={allowed()}
        fallback={
          <p class="break-words text-koma-dim">
            You need permission to manage this Space to start a coordinator.
          </p>
        }
      >
        <div class="flex min-w-0 flex-wrap items-center gap-2">
          <AgentSelect
            label="Coordinator agent"
            value={selectedId()}
            disabled={frozen()}
            onChange={(id) => setPicked(id)}
          />
          <Button
            size="sm"
            class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
            disabled={frozen() || !selectedId()}
            onClick={() => void onStart()}
          >
            Start
          </Button>
        </div>
        <p class="break-words text-koma-dim">
          Turns on workers for this Space, opens {label()} in a new tab and
          tells it how to use them. Runs:{" "}
          <code class="break-all">{command()}</code>
        </p>
      </Show>
      {props.approvalMode?.()}
      <Show when={allowed() && (props.agents ?? []).length > 0}>
        <div class="border-b border-koma-border pb-1 text-[11px] font-semibold text-koma-dim">
          OR USE AN AGENT THAT IS OPEN
        </div>
        <For each={props.agents ?? []}>
          {(agent) => {
            const full = `${agent.title ? `${agent.title} · ` : ""}${agent.name}${
              agent.status ? ` ${agent.status}` : ""
            }`;
            return (
              <div class="flex min-w-0 flex-wrap items-center gap-2">
                <span class="min-w-0 flex-1 truncate" title={full}>
                  {full}
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                  disabled={frozen()}
                  onClick={() => void onAdopt(agent.tabId, agent.pane)}
                >
                  Let it use workers
                </Button>
              </div>
            );
          }}
        </For>
        <p class="break-words text-koma-dim">
          No restart. The text is pasted into its terminal; you press Enter.
        </p>
      </Show>
      <Show when={error()}>
        <p role="alert" class="select-text break-words text-destructive">
          {error()}
        </p>
      </Show>
    </section>
  );
}
