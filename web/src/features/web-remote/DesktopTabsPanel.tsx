import { createEffect, createSignal, For, Show } from "solid-js";
import { Button } from "@/ui/button";
import { activePane, createTabsSnapshot, type RemoteTab, type TabSnapshot } from "@/web/tabs";
import { RemoteTerminal } from "@/web/terminal/RemoteTerminal";

export type DesktopTabEntry = {
  windowLabel: string;
  tab: RemoteTab;
};

export function otherWindowTabs(
  snapshot: TabSnapshot | null,
  myLabel: string,
): DesktopTabEntry[] {
  if (!snapshot) return [];
  return snapshot.tabs
    .filter((tab) => tab.window !== myLabel)
    .map((tab) => ({ windowLabel: tab.window, tab }));
}

/**
 * Tabs on other desktop windows, with takeover. Ported from React.
 * `emitTo` and `currentWindowLabel` are injected so no Tauri window/event
 * API is pulled into this module; the desktop shell passes real ones.
 */
export function DesktopTabsPanel(props: {
  activeSpaceId: string;
  localTerminalTabs: ReadonlyArray<{ id: number; title: string }>;
  onSendBack: (tabId: number) => void;
  emitTo: (windowLabel: string, event: string, payload: unknown) => Promise<unknown>;
  currentWindowLabel: string;
}) {
  const tabs = createTabsSnapshot();
  const [selected, setSelected] = createSignal<DesktopTabEntry | null>(null);
  const [canInput, setCanInput] = createSignal(false);

  createEffect(() => props.currentWindowLabel, () => {
    void fetch("/api/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((me: { grant?: { input?: boolean } } | null) => {
        setCanInput(Boolean(me?.grant?.input));
      })
      .catch(() => {});
  });

  const entries = () => otherWindowTabs(tabs.snapshot(), props.currentWindowLabel);
  const selectedPane = () => (selected() ? activePane(selected()!.tab) : undefined);
  const selectedPtyId = () => selectedPane()?.ptyId ?? null;

  return (
    <div class="flex h-full min-h-0 flex-col gap-2 p-2 text-xs">
      <div class="flex items-center justify-between px-1 text-[11px] font-medium text-muted-foreground">
        <span>Desktop windows</span>
        <span>{entries().length}</span>
      </div>
      <Show
        when={selected() && selectedPtyId() !== null}
        fallback={
          <div class="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
            <Show when={entries().length === 0} fallback={
              <For each={entries()}>
                {(entry) => {
                  const pane = activePane(entry.tab);
                  const hasPty = pane?.ptyId != null;
                  return (
                    <div class="flex items-center gap-2 rounded px-1 py-1 hover:bg-accent">
                      <button
                        type="button"
                        disabled={!hasPty}
                        onClick={() => setSelected(entry)}
                        class="min-w-0 flex-1 truncate text-left disabled:opacity-50"
                      >
                        {entry.tab.title} <span class="text-muted-foreground">({entry.windowLabel})</span>
                      </button>
                      <Show when={hasPty}>
                        <Button size="sm" variant="outline" class="h-6 px-2 text-[11px]" onClick={() => setSelected(entry)}>View</Button>
                      </Show>
                    </div>
                  );
                }}
              </For>
            }>
              <p class="px-1 py-2 text-[11px] text-muted-foreground">No tabs open on other windows.</p>
            </Show>
          </div>
        }
      >
        <div class="flex min-h-0 flex-1 flex-col gap-1.5 rounded border border-border/60 bg-card/40 p-1.5">
          <div class="flex items-center justify-between gap-2">
            <span class="truncate font-medium">{selected()!.tab.title} ({selected()!.windowLabel})</span>
            <div class="flex items-center gap-1">
              <Button
                size="sm"
                variant="outline"
                class="h-6 px-2 text-[11px]"
                onClick={() => {
                  void props.emitTo(selected()!.windowLabel, "remote:take-over-tab", {
                    tabId: selected()!.tab.id,
                    targetWindow: props.currentWindowLabel,
                    spaceId: props.activeSpaceId,
                  });
                  setSelected(null);
                }}
              >
                Take over
              </Button>
              <Button size="sm" variant="ghost" class="h-6 px-2 text-[11px]" onClick={() => setSelected(null)}>Close</Button>
            </div>
          </div>
          <div class="min-h-0 flex-1 overflow-hidden rounded border border-border/40">
            <RemoteTerminal ptyId={selectedPtyId()!} typing={canInput()} />
          </div>
        </div>
      </Show>
    </div>
  );
}
