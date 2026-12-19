import { Icon } from "@/ui/Icon";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  type ResizablePanelHandle,
} from "@/ui/resizable/Resizable";
import {
  Alert02Icon,
  ComputerIcon,
  FolderGitTwoIcon,
  FolderTreeIcon,
} from "@hugeicons/core-free-icons";
import type { JSX } from "@solidjs/web";
import { createSignal, For, onCleanup, onSettled, Show } from "solid-js";

export type SidebarView = "explorer" | "source-control" | "problems" | "desktop";
const VIEWS: readonly SidebarView[] = ["explorer", "source-control", "problems", "desktop"];
type Explorer = { focus(): void; isFocused(): boolean };

const widthKey = "terax.sidebar.width";
const viewKey = "terax.sidebar.view";
const collapsedKey = "terax.sidebar.collapsed";

function read(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage may be unavailable */
  }
}

function clampWidth(width: number) {
  return Math.min(480, Math.max(220, Math.round(width)));
}

export function createSidebar(explorer?: () => Explorer | undefined) {
  const storedWidth = Number.parseInt(read(widthKey) ?? "", 10);
  let width = Number.isFinite(storedWidth) ? clampWidth(storedWidth) : 260;
  const storedView = read(viewKey) as SidebarView | null;
  let currentView: SidebarView =
    storedView && VIEWS.includes(storedView) ? storedView : "explorer";
  let hidden = read(collapsedKey) === "1";
  const initialWidth = hidden ? 0 : width;
  const [view, setView] = createSignal(currentView);
  const [collapsed, setCollapsed] = createSignal(hidden);
  let panel: ResizablePanelHandle | undefined;
  let focusFrame = 0;
  let widthTimer: ReturnType<typeof setTimeout> | undefined;
  let returnFocus: HTMLElement | null = null;

  function selectView(next: SidebarView) {
    if (next === currentView) return;
    currentView = next;
    setView(next);
    write(viewKey, next);
  }

  function openView(next: SidebarView) {
    selectView(next);
    if (hidden) panel?.resize(width);
  }

  onCleanup(() => {
    cancelAnimationFrame(focusFrame);
    if (widthTimer !== undefined) {
      clearTimeout(widthTimer);
      write(widthKey, String(width));
    }
  });

  return {
    view,
    collapsed,
    initialWidth,
    register(handle: ResizablePanelHandle) {
      panel = handle;
    },
    selectView,
    openView,
    toggle() {
      if (hidden) panel?.resize(width);
      else panel?.collapse();
    },
    cycleView(next: SidebarView) {
      if (!hidden && currentView === next) panel?.collapse();
      else openView(next);
    },
    onResize(size: number) {
      const next = size <= 0;
      if (next === hidden) return;
      hidden = next;
      setCollapsed(next);
      write(collapsedKey, next ? "1" : "0");
    },
    persistWidth(isUserInteraction: boolean) {
      const next = panel?.getSize().inPixels ?? 0;
      if (!isUserInteraction || next <= 0) return;
      width = clampWidth(next);
      clearTimeout(widthTimer);
      widthTimer = setTimeout(() => {
        widthTimer = undefined;
        write(widthKey, String(width));
      }, 200);
    },
    toggleExplorerFocus() {
      if (!hidden && currentView === "explorer" && explorer?.()?.isFocused()) {
        if (returnFocus?.isConnected) returnFocus.focus();
        else if (document.activeElement instanceof HTMLElement)
          document.activeElement.blur();
        returnFocus = null;
        return;
      }
      const active = document.activeElement;
      returnFocus =
        active instanceof HTMLElement && active !== document.body
          ? active
          : null;
      openView("explorer");
      cancelAnimationFrame(focusFrame);
      focusFrame = requestAnimationFrame(() => explorer?.()?.focus());
    },
  };
}

const views = [
  { id: "explorer", label: "Files", icon: FolderTreeIcon },
  { id: "source-control", label: "Git", icon: FolderGitTwoIcon },
  { id: "problems", label: "Problems", icon: Alert02Icon },
  { id: "desktop", label: "Desktop", icon: ComputerIcon },
] as const;

/** The rail under the sidebar: Files, Git, Problems, and Desktop in a
 * browser. Below 240px it keeps only the icons. */
export function SidebarRail(props: {
  view: SidebarView;
  onSelect: (view: SidebarView) => void;
  changedCount?: number;
  problemCount?: number;
  desktop?: boolean;
}) {
  const [compact, setCompact] = createSignal(false);
  let rail!: HTMLDivElement;
  onSettled(() => {
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) setCompact(entry.contentRect.width < 240);
    });
    observer.observe(rail);
    return () => observer.disconnect();
  });
  const badge = (id: SidebarView) =>
    id === "source-control"
      ? (props.changedCount ?? 0)
      : id === "problems"
        ? (props.problemCount ?? 0)
        : 0;
  const text = (n: number) => (n > 99 ? "99+" : String(n));
  return (
    <div
      ref={rail}
      style={{ height: "36px" }}
      class="flex shrink-0 items-stretch gap-0.5 border-t border-border/60 bg-foreground/[0.025] px-1 py-1"
    >
      <For each={views.filter((v) => v.id !== "desktop" || props.desktop)}>
        {(view) => (
          <button
            type="button"
            aria-label={view.label}
            aria-pressed={view.id === props.view ? "true" : "false"}
            title={view.label}
            onClick={() => props.onSelect(view.id)}
            class={[
              "group relative flex flex-1 cursor-pointer items-center justify-center rounded-md text-[11px] font-medium outline-none transition-colors duration-[var(--dur-base)] focus-visible:ring-2 focus-visible:ring-primary/40",
              compact() ? "gap-0 px-0" : "gap-1.5 px-1",
              view.id === props.view
                ? "bg-foreground/[0.07] text-foreground dark:bg-foreground/[0.09]"
                : "text-muted-foreground hover:bg-foreground/[0.045] hover:text-foreground",
            ]}
          >
            <span class="relative inline-flex shrink-0">
              <Icon
                icon={view.icon}
                size={14}
                strokeWidth={view.id === props.view ? 2 : 1.75}
                class="shrink-0 transition-[stroke-width] duration-[var(--dur-base)]"
              />
              <Show when={compact() && badge(view.id) > 0}>
                <span class="absolute -right-1.5 -top-1 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full border border-border/60 bg-card px-0.5 text-[8px] font-semibold leading-none tabular-nums text-muted-foreground/95">
                  {text(badge(view.id))}
                </span>
              </Show>
            </span>
            <Show when={!compact()}>
              <span class="min-w-0 truncate">{view.label}</span>
            </Show>
            <Show when={!compact() && badge(view.id) > 0}>
              <span class="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full border border-border/60 bg-card px-1 text-[9px] font-semibold leading-none tabular-nums text-muted-foreground/95">
                {text(badge(view.id))}
              </span>
            </Show>
          </button>
        )}
      </For>
    </div>
  );
}

export function Sidebar(props: {
  controller: ReturnType<typeof createSidebar>;
  changedCount?: number;
  problemCount?: number;
  /** A browser on `/app`: the Desktop panel joins the rail. */
  desktop?: boolean;
  renderView: (view: SidebarView) => JSX.Element;
  children: JSX.Element;
}) {
  const sidebar = props.controller;
  return (
    <ResizablePanelGroup
      class="min-h-0 flex-1"
      onLayoutChanged={(_, meta) =>
        sidebar.persistWidth(meta.isUserInteraction)
      }
    >
      <ResizablePanel
        id="sidebar"
        defaultSize={sidebar.initialWidth}
        minSize={220}
        maxSize={480}
        collapsible
        collapsedSize={0}
        panelRef={sidebar.register}
        onResize={(size) => sidebar.onResize(size.inPixels)}
      >
        <div
          class="h-full min-h-0 pl-2 pr-0.5"
          inert={sidebar.collapsed()}
          aria-hidden={sidebar.collapsed() ? "true" : undefined}
        >
          <div class="terax-pane flex h-full min-h-0 flex-col">
            <Show when={sidebar.view()} keyed>
              {(view) => (
                <div class="terax-panel-in min-h-0 flex-1">
                  {props.renderView(view)}
                </div>
              )}
            </Show>
            <SidebarRail
              view={sidebar.view()}
              onSelect={sidebar.selectView}
              changedCount={props.changedCount}
              problemCount={props.problemCount}
              desktop={props.desktop}
            />
          </div>
        </div>
      </ResizablePanel>
      <ResizableHandle
        aria-label="Sidebar width"
        class="w-1 rounded-full bg-transparent transition-colors duration-[var(--dur-fast)] after:w-4 hover:bg-border"
      />
      <ResizablePanel id="workspace" defaultSize="78%" minSize="30%">
        {props.children}
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}
