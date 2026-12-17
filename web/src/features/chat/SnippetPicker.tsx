import { cn } from "@/core/utils";
import { Icon } from "@/ui/Icon";
import { HashtagIcon } from "@hugeicons/core-free-icons";
import { For, Show } from "solid-js";

type IconData = readonly (readonly [string, Readonly<Record<string, number | string>>])[];

export type PickerItem =
  | { kind: "snippet"; snippet: unknown }
  | { kind: "command"; command: unknown };

export function SnippetPickerContent(props: {
  items: readonly PickerItem[];
  activeIndex: number;
  onPick: (item: PickerItem) => void;
  onHover: (index: number) => void;
}) {
  const commands = () => props.items.filter((it) => it.kind === "command");
  const snippets = () => props.items.filter((it) => it.kind === "snippet");

  const itemsWithIndex = () => {
    let c = -1;
    const out: { item: PickerItem; index: number }[] = [];
    for (const it of props.items) {
      c += 1;
      out.push({ item: it, index: c });
    }
    return out;
  };

  return (
    <div class="w-72 overflow-hidden rounded-lg border border-border/60 bg-popover p-0 shadow-xl">
      <Show
        when={props.items.length > 0}
        fallback={
          <div class="px-3 py-2.5 text-[11px] text-muted-foreground">
            No matches. Add snippets in Settings → Agents.
          </div>
        }
      >
        <div class="max-h-64 overflow-y-auto py-1">
          <Show when={commands().length > 0}>
            <SectionHeader label="Pre-built snippets" />
            <ul>
              <For each={itemsWithIndex().filter((x) => x.item.kind === "command")}>
                {(row) => {
                  const it = row.item as Extract<PickerItem, { kind: "command" }>;
                  const c = it.command as { name: string; label: string; icon?: IconData };
                  return (
                    <li>
                      <button
                        type="button"
                        onMouseEnter={() => props.onHover(row.index)}
                        onClick={() => props.onPick(it)}
                        class={cn(
                          "flex w-full items-center gap-2 px-2 py-1.5 text-left text-[12px]",
                          row.index === props.activeIndex
                            ? "bg-accent"
                            : "hover:bg-accent/60",
                        )}
                      >
                        <Icon icon={c.icon ?? HashtagIcon} size={13} strokeWidth={1.75} class="text-muted-foreground" />
                        <span class="flex min-w-0 flex-1 flex-col">
                          <span class="flex items-center gap-1.5">
                            <span class="font-mono text-muted-foreground">
                              #{c.name}
                            </span>
                            <span class="font-medium">{c.label}</span>
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                }}
              </For>
            </ul>
          </Show>
          <Show when={snippets().length > 0}>
            <SectionHeader label="Snippets" />
            <ul>
              <For each={itemsWithIndex().filter((x) => x.item.kind === "snippet")}>
                {(row) => {
                  const it = row.item as Extract<PickerItem, { kind: "snippet" }>;
                  const s = it.snippet as { handle: string; name: string; description?: string };
                  return (
                    <li>
                      <button
                        type="button"
                        onMouseEnter={() => props.onHover(row.index)}
                        onClick={() => props.onPick(it)}
                        class={cn(
                          "flex w-full flex-col items-start gap-0.5 px-2 py-1.5 text-left text-[12px]",
                          row.index === props.activeIndex
                            ? "bg-accent"
                            : "hover:bg-accent/60",
                        )}
                      >
                        <span class="flex w-full items-center gap-1.5">
                          <span class="font-mono text-muted-foreground">
                            #{s.handle}
                          </span>
                          <span class="font-medium">{s.name}</span>
                        </span>
                        <Show when={s.description}>
                          <span class="line-clamp-1 text-[10.5px] text-muted-foreground">
                            {s.description}
                          </span>
                        </Show>
                      </button>
                    </li>
                  );
                }}
              </For>
            </ul>
          </Show>
        </div>
      </Show>
    </div>
  );
}

// Alias to satisfy task naming.
export const SnippetPicker = SnippetPickerContent;

function SectionHeader(props: { label: string }) {
  return (
    <div class="px-2 pt-1.5 pb-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground/70">
      {props.label}
    </div>
  );
}
