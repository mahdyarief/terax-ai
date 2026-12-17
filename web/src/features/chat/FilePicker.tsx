import { cn } from "@/core/utils";
import { FileIcon } from "@/ui/FileIcon";
import { Spinner } from "@/ui/spinner";
import { For, Show } from "solid-js";

export function FilePickerContent(props: {
  files: readonly string[];
  activeIndex: number;
  indexing: boolean;
  truncated: boolean;
  hasWorkspace: boolean;
  onPick: (file: string) => void;
  onHover: (index: number) => void;
}) {
  const itemRefs: (HTMLButtonElement | null)[] = [];
  let listRef: HTMLDivElement | undefined;


  return (
    <div class="w-80 overflow-hidden rounded-lg border border-border/60 bg-popover p-0 shadow-xl">
      <div class="border-b border-border/60 px-2.5 py-1.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground/70">
        Workspace files
      </div>
      <Show when={!props.hasWorkspace}>
        <div class="px-3 py-3 text-[11px] text-muted-foreground">
          No workspace open
        </div>
      </Show>
      <Show when={props.hasWorkspace && props.indexing && props.files.length === 0}>
        <div class="flex items-center gap-2 px-3 py-3 text-[11px] text-muted-foreground">
          <Spinner class="size-3" />
          <span>Indexing workspace…</span>
        </div>
      </Show>
      <Show when={props.hasWorkspace && !props.indexing && props.files.length === 0}>
        <div class="px-3 py-3 text-[11px] text-muted-foreground">
          No matching files
        </div>
      </Show>
      <Show when={props.hasWorkspace && props.files.length > 0}>
        <div ref={listRef} class="max-h-64 overflow-y-auto py-1">
            <For each={[...props.files]}>
              {(path, idx) => {
                const slash = path.lastIndexOf("/");
                const name = slash === -1 ? path : path.slice(slash + 1);
                const dir = slash === -1 ? "" : path.slice(0, slash);
                return (
                  <button
                    ref={(el) => {
                      itemRefs[idx()] = el;
                    }}
                    type="button"
                    onClick={() => props.onPick(path)}
                    onMouseEnter={() => props.onHover(idx())}
                    class={cn(
                      "flex w-full items-center gap-2 px-2 py-1.5 text-left text-[12px]",
                      idx() === props.activeIndex ? "bg-accent" : "hover:bg-accent/60",
                    )}
                  >
                    <FileIcon name={name} class="size-4 shrink-0" />
                    <span class="flex min-w-0 flex-1 items-baseline gap-1.5">
                      <span class="truncate font-medium">{name}</span>
                      <Show when={dir}>
                        <span class="truncate text-[10.5px] text-muted-foreground">
                          {dir}
                        </span>
                      </Show>
                    </span>
                  </button>
                );
              }}
            </For>
          </div>
          <Show when={props.truncated}>
            <div class="border-t border-border/60 px-2.5 py-1.5 text-[10px] text-muted-foreground">
              Workspace is large - refine your query to narrow results.
            </div>
          </Show>
      </Show>
    </div>
  );
}

export const FilePicker = FilePickerContent;

