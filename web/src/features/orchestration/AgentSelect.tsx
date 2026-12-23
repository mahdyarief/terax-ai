import { agentSettings, enabledAgentProfiles } from "@/features/agents";
import { createMemo, For, Show } from "solid-js";

/** Only the shape: the host decides whether the agent exists. */
export const AGENT_ID_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;

export const agentName = (id: string) =>
  enabledAgentProfiles(agentSettings()).find((a) => a.id === id)?.label ?? id;

export default function AgentSelect(props: {
  label: string;
  value: string;
  disabled: boolean;
  onChange: (id: string) => void;
}) {
  const agents = createMemo(() => enabledAgentProfiles(agentSettings()));
  return (
    <select
      aria-label={props.label}
      class="min-w-0 max-w-40 border border-koma-border bg-koma-bg p-2 text-xs pointer-coarse:min-h-11"
      value={props.value}
      disabled={props.disabled}
      onChange={(e) => props.onChange(e.currentTarget.value)}
    >
      <Show when={!agents().some((a) => a.id === props.value)}>
        <option value={props.value} selected>
          {props.value}
          {agents().length > 0 && " (unavailable)"}
        </option>
      </Show>
      <For each={agents()}>
        {(agent) => (
          <option value={agent.id} selected={agent.id === props.value}>
            {agent.label}
          </option>
        )}
      </For>
    </select>
  );
}
