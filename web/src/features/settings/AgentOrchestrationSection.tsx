import { commands, type Stamp, type WorkspaceEnv } from "@/core/commands";
import { errorMessage } from "@/core/errorMessage";
import { getRemoteContext, isRemoteWorkspace } from "@/core/remoteWorkspace";
import { useTopic } from "@/core/state";
import { Switch } from "@/ui/switch";
import { invoke } from "@tauri-apps/api/core";
import {
  createEffect,
  createSignal,
  For,
  Loading,
  lazy,
  onSettled,
  Show,
} from "solid-js";
import { SectionHeader, SettingRow } from "./form";

const McpManager = lazy(() => import("./mcp/McpManager"));
type Target = {
  mcpRoot?: string;
  root?: string | null;
  env?: WorkspaceEnv;
  id: string;
  name: string;
  orchestration?: {
    enabled: boolean;
    revision: number;
    activationEpoch: number;
  };
  orchestrationManage?: boolean;
};
type Snapshot = { activeId: string | null; spaces: Target[]; stamp: Stamp };

export function AgentOrchestrationSection() {
  const remote = isRemoteWorkspace();
  const fullAccess = () => {
    const grant = getRemoteContext()?.grant;
    return grant?.input === true && grant.tabs === true && grant.app === true;
  };
  const topic = remote
    ? (useTopic("workspace") as { value?: Snapshot })
    : undefined;
  const [local, setLocal] = createSignal<Snapshot>();
  const [selected, select] = createSignal<string>();
  const [error, setError] = createSignal("");
  const [saving, setSaving] = createSignal(false);
  const snapshot = () => (topic ? topic.value : local());
  const target = () =>
    snapshot()?.spaces.find((space) => space.id === selected());
  const mcpRoot = () => {
    const space = target();
    if (!space) return undefined;
    if (!remote) return space.mcpRoot;
    if (!fullAccess() || space.env?.kind !== "local") return undefined;
    return space.root ?? undefined;
  };
  let generation = 0;
  async function refresh() {
    const current = ++generation;
    try {
      const value = await invoke<Snapshot>("orchestration_settings_snapshot");
      if (current === generation) setLocal(value);
    } catch (e) {
      if (current !== generation) return;
      setLocal(undefined);
      setError(errorMessage(e));
    }
  }
  onSettled(() => {
    if (remote) return;
    void refresh();
    const focus = () => void refresh();
    window.addEventListener("focus", focus);
    return () => {
      generation++;
      window.removeEventListener("focus", focus);
    };
  });
  // Pin the original Space even if the active terminal changes underneath Settings.
  createEffect(
    () => snapshot()?.activeId,
    (id) => {
      if (id) select((previous) => previous ?? id);
    },
  );
  async function toggle(enabled: boolean) {
    const space = target();
    const control = space?.orchestration;
    const base = snapshot()?.stamp;
    if (!space?.orchestrationManage || !control || !base || saving()) return;
    setSaving(true);
    setError("");
    try {
      await commands.workspaceCommand(
        {
          kind: "setOrchestration",
          spaceId: space.id,
          expectedRevision: control.revision,
          activationEpoch: control.activationEpoch,
          enabled,
        },
        base,
      );
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      if (!remote) await refresh();
      setSaving(false);
    }
  }
  return (
    <div class="flex flex-col gap-5">
      <SectionHeader
        title="Agent Orchestration"
        description="Coordinate CLI workers in the selected workspace. Each workspace starts with orchestration off."
      />
      <label class="flex flex-col gap-1.5 text-xs">
        Workspace
        <select
          class="h-8 rounded border border-border bg-background px-2"
          value={selected() ?? ""}
          disabled={saving() || !snapshot()?.spaces.length}
          onChange={(event) => {
            select(event.currentTarget.value);
            setError("");
          }}
        >
          <option value="" disabled>
            Select a workspace
          </option>
          <For each={snapshot()?.spaces ?? []}>
            {(space) => <option value={space.id}>{space.name}</option>}
          </For>
        </select>
      </label>
      <Show
        when={target()}
        fallback={
          <p role="status" class="text-xs">
            Select an available workspace.
          </p>
        }
      >
        <SettingRow
          label="Agent Orchestration"
          description="Turning this off cancels pending delegation. Running terminals stay open for manual use."
        >
          <Switch
            aria-label={`Agent Orchestration for ${target()?.name}`}
            checked={target()?.orchestration?.enabled === true}
            disabled={
              saving() ||
              !snapshot()?.stamp ||
              !target()?.orchestrationManage ||
              !target()?.orchestration
            }
            onCheckedChange={(value) => void toggle(value)}
          />
        </SettingRow>
        <Show when={!target()?.orchestrationManage}>
          <p class="text-xs text-muted-foreground">
            This device needs permission to manage orchestration in this
            workspace.
          </p>
        </Show>
      </Show>
      <Show when={mcpRoot()} keyed>
        {(root) => (
          <Loading>
            <McpManager root={root} />
          </Loading>
        )}
      </Show>
      <Show when={error()}>
        <p role="alert" class="select-text text-xs text-destructive">
          {error()}
        </p>
      </Show>
    </div>
  );
}
