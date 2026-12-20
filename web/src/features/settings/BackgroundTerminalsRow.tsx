import { Button } from "@/ui/button";
import type { Switch } from "@/ui/switch";
import { toast } from "@/ui/toast";
import { createSignal, For, onSettled, Show } from "solid-js";
import { SettingRow, useSettings } from "./form";
import {
  hostDetached,
  hostRowText,
  hostStatus,
  hostStopAll,
  setHostEnabled,
  type DetachedShell,
  type HostRowState,
} from "@/features/terminal/lib/host";

// `Switch` comes from the page: importing it here splits it into its own startup
// chunk and the settings window goes over its size budget.
export function BackgroundTerminalsRow(props: { Switch: typeof Switch }) {
  const settings = useSettings();
  const prefs = () => settings.prefs;
  const update = (patch: Parameters<typeof settings.update>[0]) =>
    settings.update(patch);
  const [host, setHost] = createSignal<HostRowState>({ kind: "loading" });
  const [detached, setDetached] = createSignal<DetachedShell[]>([]);

  async function refreshHost() {
    try {
      const status = await hostStatus();
      setHost({ kind: "ok", status });
      setDetached(status.running ? await hostDetached().catch(() => []) : []);
    } catch (error) {
      setHost({ kind: "error", message: String(error) });
      setDetached([]);
    }
  }

  async function toggleHost(value: boolean) {
    await update({ terminalHost: value }).catch(() => {});
    try {
      setHost({ kind: "ok", status: await setHostEnabled(value) });
      await refreshHost();
    } catch (error) {
      toast.error("Background terminals could not start", {
        description: `${String(error)} Terminals keep running inside Terax.`,
      });
      await refreshHost();
    }
  }

  async function stopAllHosts() {
    try {
      const closed = await hostStopAll();
      toast.message(
        closed === 1 ? "Stopped 1 terminal" : `Stopped ${closed} terminals`,
      );
    } finally {
      await refreshHost();
    }
  }

  onSettled(() => {
    void refreshHost();
  });

  return (
    <>
      <SettingRow
        label="Background terminals"
        description="Shells belong to a small background host, so they keep running when Terax restarts or updates. The host starts with Terax; turn this off and terminals run inside the app as before."
      >
        <div class="flex items-center gap-3">
          <span class="text-[12px] text-muted-foreground">
            {hostRowText(host())}
          </span>
          <Show
            when={
              host().kind === "ok" &&
              (host() as { kind: "ok"; status: { running: boolean } }).status
                .running
            }
          >
            <Button
              size="sm"
              variant="outline"
              onClick={() => void stopAllHosts()}
            >
              Stop all
            </Button>
          </Show>
          <props.Switch
            aria-label="Background terminals"
            checked={prefs().terminalHost}
            onCheckedChange={(value) => void toggleHost(value)}
          />
        </div>
      </SettingRow>
      <Show when={detached().length > 0}>
        <div class="flex flex-col gap-1 rounded-md border border-border/60 p-3">
          <span class="text-[12px] font-medium">
            Detached terminals ({detached().length})
          </span>
          <span class="text-[11px] text-muted-foreground">
            Shells the background host still runs that no tab of this window
            shows. Open a new terminal to keep working; they are never closed
            without you asking.
          </span>
          <ul class="flex flex-col gap-0.5 pt-1">
            <For each={detached()}>
              {(shell) => (
                <li class="truncate text-[11px] text-muted-foreground">
                  {shell.title ?? `terminal ${shell.id}`}
                  {shell.cwd ? ` · ${shell.cwd}` : ""}
                  {shell.agent ? ` · ${shell.agent}` : ""}
                </li>
              )}
            </For>
          </ul>
        </div>
      </Show>
    </>
  );
}
