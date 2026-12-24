import { Icon } from "@/ui/Icon";
import {
  BotIcon,
  Flowchart01Icon,
  Settings01Icon,
  Alert02Icon,
  ComputerIcon,
  FolderGitTwoIcon,
  FolderTreeIcon,
} from "@hugeicons/core-free-icons";
import { createMemo, createSignal, For, lazy, Loading, Show } from "solid-js";
import type { SidebarView } from "./Sidebar";
import { read, write } from "./storage";

const views = [
  { id: "explorer", label: "Files", icon: FolderTreeIcon },
  { id: "source-control", label: "Git", icon: FolderGitTwoIcon },
  { id: "problems", label: "Problems", icon: Alert02Icon },
  { id: "agents", label: "Agents", icon: BotIcon },
  { id: "diagrams", label: "Diagrams", icon: Flowchart01Icon },
  { id: "desktop", label: "Desktop", icon: ComputerIcon },
] as const;

const RailSettings = lazy(() => import("./RailSettings"));

const orderKey = (web?: boolean) =>
  web ? "terax.sidebar.web" : "terax.sidebar.native";

export function SidebarRail(props: {
  view: SidebarView;
  onSelect: (view: SidebarView) => void;
  changedCount?: number;
  problemCount?: number;
  desktop?: boolean;
}) {
  const known = views.filter((item) => item.id !== "desktop" || props.desktop);
  const available = createMemo(() => known);
  const key = orderKey(props.desktop);
  const defaults = known.map((item) => item.id);
  const stored = read(key)?.split(",") ?? [];
  const initial = [...new Set(stored)].filter((id): id is SidebarView =>
    defaults.some((value) => value === id),
  );
  const [order, setOrder] = createSignal(initial.length ? initial : defaults);
  const [editing, edit] = createSignal(false);
  const shown = createMemo(() => {
    const list = order().flatMap((id) =>
      available().filter((v) => v.id === id),
    );
    return list.length ? list : known.filter((v) => v.id === "explorer");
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
      data-sidebar-switch=""
      class="flex h-9 max-md:h-11 shrink-0 items-stretch gap-0.5 border-t border-koma-border bg-koma-panel p-1"
    >
      <For each={shown()}>
        {(view) => (
          <button
            type="button"
            aria-label={view.label}
            aria-pressed={view.id === props.view ? "true" : "false"}
            title={view.label}
            aria-description={
              badge(view.id) ? String(badge(view.id)) : undefined
            }
            onClick={() => props.onSelect(view.id)}
            class={[
              "flex min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-md text-[11px] font-medium outline-none transition-colors duration-[var(--dur-base)] focus-visible:ring-2 focus-visible:ring-koma-accent/50",
              view.id === props.view
                ? "bg-koma-active text-koma-fg"
                : "text-koma-dim hover:bg-koma-hover hover:text-koma-fg",
            ]}
          >
            <span class="relative inline-flex shrink-0">
              <Icon
                icon={view.icon}
                size={15}
                strokeWidth={view.id === props.view ? 2 : 1.6}
                class="shrink-0"
              />
              <Show when={badge(view.id) > 0}>
                <span class="absolute -right-1.5 -top-1 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full border border-koma-border bg-koma-hover px-0.5 text-[8px] font-semibold leading-none tabular-nums text-koma-fg opacity-85">
                  {text(badge(view.id))}
                </span>
              </Show>
            </span>
            <Show when={shown().length <= 3}>
              <span class="truncate">{view.label}</span>
            </Show>
          </button>
        )}
      </For>
      <button
        type="button"
        title="Customize sidebar"
        aria-label="Customize sidebar"
        class="grid w-7 max-md:w-10 shrink-0 place-items-center rounded-md text-koma-dim hover:bg-koma-hover hover:text-koma-fg"
        onClick={() => edit(true)}
      >
        <Icon icon={Settings01Icon} size={14} />
      </button>
      <Show when={editing()}>
        <Loading>
          <RailSettings
            items={available()}
            order={shown().map((v) => v.id)}
            onClose={() => edit(false)}
            onSave={(ids) => {
              const first = ids[0];
              if (!first) return;
              setOrder(ids);
              write(key, ids.join(","));
              if (!ids.includes(props.view)) props.onSelect(first);
              edit(false);
            }}
          />
        </Loading>
      </Show>
    </div>
  );
}
