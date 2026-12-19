import { createMemo, createSignal, For, Show } from "solid-js";
import {
  buildOutlineModel,
  formatDepthLabel,
  type TocHeading,
} from "./useMarkdownHeadings";

export function OnThisPage(props: {
  headings: TocHeading[];
  activeHeadingId?: string;
  onNavigate: (heading: TocHeading) => void;
  onHide?: () => void;
}) {
  const [collapsedKeys, setCollapsedKeys] = createSignal<Set<string>>(
    new Set(),
  );
  const [maxHeadingLevel, setMaxHeadingLevel] = createSignal(3);

  const visible = createMemo(() =>
    props.headings.filter((h) => h.level <= maxHeadingLevel()),
  );
  const model = createMemo(() => buildOutlineModel(visible(), collapsedKeys()));
  const canCollapseAll = createMemo(() => model().parentKeys.some((k) => !collapsedKeys().has(k)));
  const canExpandAll = createMemo(() => collapsedKeys().size > 0);

  const toggleCollapsed = (key: string) => {
    setCollapsedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return (
    <div class="flex h-full min-h-0 flex-col">
      <div class="flex items-center justify-between gap-1 border-b border-border/60 pb-1.5">
        <span class="truncate text-[10px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/80">
          On this page
        </span>
        <div class="flex items-center gap-0.5">
          <div class="relative shrink-0">
            <button
              type="button"
              onClick={() => setMaxHeadingLevel((l) => (l >= 6 ? 1 : l + 1))}
              title="Outline options"
              class="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground/70 hover:bg-accent hover:text-accent-foreground"
            >
              {formatDepthLabel(maxHeadingLevel())}
            </button>
          </div>
          <Show when={props.onHide}>
            <button
              type="button"
              onClick={() => props.onHide?.()}
              title="Hide outline"
              class="rounded p-0.5 text-muted-foreground/70 hover:bg-accent hover:text-accent-foreground"
            >
              ×
            </button>
          </Show>
        </div>
      </div>
      <div class="flex items-center gap-2 py-1">
        <button
          type="button"
          disabled={!canCollapseAll()}
          onClick={() => setCollapsedKeys(new Set(model().parentKeys))}
          class="text-[11px] text-muted-foreground/70 hover:text-foreground disabled:opacity-40"
        >
          Collapse all
        </button>
        <button
          type="button"
          disabled={!canExpandAll()}
          onClick={() => setCollapsedKeys(new Set())}
          class="text-[11px] text-muted-foreground/70 hover:text-foreground disabled:opacity-40"
        >
          Expand all
        </button>
        </div>
      </div>

      <Show
        when={visible().length > 0}
        fallback={
          <div class="px-2 py-3 text-[12px] text-muted-foreground">
            {props.headings.length - visible().length > 0 ? (
              <button
                type="button"
                class="underline hover:text-foreground"
                onClick={() => setMaxHeadingLevel(6)}
              >
                {props.headings.length - visible().length} deeper heading
                {props.headings.length - visible().length === 1 ? "" : "s"}{" "}
                hidden — show all
              </button>
            ) : (
              "No headings"
            )}
          </div>
        }
      >
        <div class="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto py-1">
          <For each={model().rows}>
            {(row) => (
              <div
                class="group/row flex items-stretch rounded-md pr-1"
                style={{ "padding-left": `${6 + row.depth * 12}px` }}
              >
                <Show
                  when={row.hasChildren}
                  fallback={
                    <span class="me-1 w-4 shrink-0" aria-hidden="true" />
                  }
                >
                  <button
                    type="button"
                    tabindex={-1}
                    onClick={() => toggleCollapsed(row.key)}
                    class="me-1 flex w-4 shrink-0 items-center justify-center rounded text-muted-foreground/70 hover:bg-accent hover:text-accent-foreground"
                  >
                    <span
                      class="transition-transform duration-150"
                      style={{
                        transform: row.isCollapsed ? "rotate(-90deg)" : "",
                      }}
                    >
                      ▾
                    </span>
                  </button>
                </Show>
                <button
                  type="button"
                  onClick={() => props.onNavigate(row.heading)}
                  title={row.heading.text}
                  role="treeitem"
                  aria-selected={
                    row.heading.id === props.activeHeadingId ? "true" : "false"
                  }
                  aria-expanded={
                    row.hasChildren
                      ? row.isCollapsed
                        ? "false"
                        : "true"
                      : undefined
                  }
                  aria-current={
                    row.heading.id === props.activeHeadingId
                      ? "location"
                      : undefined
                  }
                  class={[
                    "min-w-0 flex-1 truncate rounded px-1 py-1 text-left text-[13px] leading-5 outline-none transition-colors focus-visible:ring-1 focus-visible:ring-ring",
                    row.heading.id === props.activeHeadingId
                      ? "bg-primary/10 font-medium text-primary"
                      : row.depth === 0
                        ? "font-medium text-foreground hover:bg-accent hover:text-accent-foreground"
                        : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
                  ].join(" ")}
                >
                  {row.heading.text}
                  {row.isCollapsed && row.hiddenCount > 0 && (
                    <span class="ms-1 text-[11px] text-muted-foreground/70">
                      +{row.hiddenCount}
                    </span>
                  )}
                </button>
              </div>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
