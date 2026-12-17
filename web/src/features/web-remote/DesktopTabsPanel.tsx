import type { SpaceMeta_Serialize, Tab_Serialize } from "@/core/commands";
import { tabLabel } from "@/features/tabs";
import { Button } from "@/ui/button";
import { For, Show } from "solid-js";

/**
 * `/app`'s Desktop panel: the host's terminal tabs in this space. The Rust
 * process owns every shell and every window or browser holds only a view,
 * so opening one here shows the same shell the desktop shows.
 */
export function DesktopTabsPanel(props: {
  space?: SpaceMeta_Serialize;
  tabs: readonly Tab_Serialize[];
  activeTabId?: number | null;
  onOpen: (tabId: number) => void;
}) {
  const terminals = () => props.tabs.filter((tab) => tab.kind === "terminal");
  return (
    <div class="flex h-full min-h-0 flex-col gap-2 p-2 text-xs">
      <div class="flex items-center justify-between px-1 text-[11px] font-medium text-muted-foreground">
        <span>Desktop windows</span>
        <span>{terminals().length}</span>
      </div>
      <div class="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
        <Show
          when={terminals().length}
          fallback={
            <p class="px-1 py-2 text-[11px] text-muted-foreground">
              No terminals open on the desktop.
            </p>
          }
        >
          <For each={terminals()}>
            {(tab) => (
              <div class="flex items-center justify-between gap-2 rounded px-1.5 py-1 hover:bg-accent/50">
                <div class="min-w-0">
                  <div class="truncate font-medium">{tabLabel(tab)}</div>
                  <div class="truncate text-[10px] text-muted-foreground">
                    {props.space?.name ?? ""}
                    {tab.id === props.activeTabId ? " · shown here" : ""}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  class="h-6 px-2 text-[11px]"
                  disabled={tab.id === props.activeTabId}
                  onClick={() => props.onOpen(tab.id)}
                >
                  Open here
                </Button>
              </div>
            )}
          </For>
        </Show>
      </div>
    </div>
  );
}
