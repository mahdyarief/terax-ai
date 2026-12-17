import { Button } from "@/ui/button";
import { Icon } from "@/ui/Icon";
import {
  ArrowDown01Icon,
  Cancel01Icon,
  FileEditIcon,
  FilePlusIcon,
  FolderAddIcon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import type { QueuedEdit_Serialize } from "@/core/commands";
import { cn } from "@/core/utils";
import type { Accessor } from "solid-js";
import {
  createSignal,
  For,
  Show,
} from "solid-js";

export interface PlanDiffReviewProps {
  queue: QueuedEdit_Serialize[] | Accessor<QueuedEdit_Serialize[]>;
  onRemove?: (id: string) => void;
  onClear?: () => void;
  onApply?: () => void | Promise<void>;
  busy?: boolean | Accessor<boolean>;
}

function read<T>(value: T | Accessor<T> | undefined): T | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "function") return (value as Accessor<T>)();
  return value;
}

function basename(p: string): string {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i >= 0 ? p.slice(i + 1) : p;
}

function diffStats(
  original: string,
  proposed: string,
): { added: number; removed: number } {
  const a = original.split("\n");
  const b = proposed.split("\n");
  const setA = new Set(a);
  const setB = new Set(b);
  let added = 0;
  let removed = 0;
  for (const line of b) if (!setA.has(line)) added++;
  for (const line of a) if (!setB.has(line)) removed++;
  return { added, removed };
}

export function PlanDiffReview(props: PlanDiffReviewProps) {
  const queue = () => read(props.queue) ?? [];
  const busy = () => read(props.busy) ?? false;
  const [localBusy, setLocalBusy] = createSignal(false);
  const isBusy = () => busy() || localBusy();

  const onApply = async () => {
    setLocalBusy(true);
    try {
      await props.onApply?.();
    } finally {
      setLocalBusy(false);
    }
  };

  return (
    <Show when={queue().length > 0}>
      <div class="absolute inset-0 z-10 flex flex-col bg-background/85 backdrop-blur-xl">
        <div class="flex items-center justify-between border-b border-border/40 px-3 py-2">
          <div class="flex flex-col">
            <span class="text-[13px] font-semibold tracking-tight">
              Plan review
            </span>
            <span class="text-[10.5px] text-muted-foreground">
              {queue().length} pending change
              {queue().length === 1 ? "" : "s"}
            </span>
          </div>
          <div class="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              class="h-7 gap-1.5 text-[11px] hover:bg-destructive/10 hover:text-destructive"
              onClick={() => props.onClear?.()}
              disabled={isBusy()}
            >
              <Icon icon={Cancel01Icon} size={12} strokeWidth={2} />
              Discard all
            </Button>
            <Button
              type="button"
              size="sm"
              class="h-7 gap-1.5 text-[11px]"
              onClick={() => void onApply()}
              disabled={isBusy()}
            >
              <Icon icon={Tick02Icon} size={12} strokeWidth={2} />
              Apply {queue().length}
            </Button>
          </div>
        </div>
        <ul class="flex flex-1 flex-col gap-1.5 overflow-auto p-3">
          <For each={queue()}>
            {(item) => (
              <PlanRow
                item={item}
                onReject={() => props.onRemove?.(item.id)}
              />
            )}
          </For>
        </ul>
      </div>
    </Show>
  );
}

function PlanRow(props: {
  item: QueuedEdit_Serialize;
  onReject: () => void;
}) {
  const [open, setOpen] = createSignal(false);
  const isDir = () => props.item.kind === "create_directory";
  const isNew = () => props.item.isNewFile && !isDir();
  const stats = () =>
    isDir() ? null : diffStats(props.item.originalContent, props.item.proposedContent);
  const IconComp = () =>
    isDir() ? FolderAddIcon : isNew() ? FilePlusIcon : FileEditIcon;

  return (
    <li class="group/row overflow-hidden rounded-md border border-border/50 bg-card">
      <div class="flex items-start gap-2 px-2.5 py-1.5">
        <button
          type="button"
          onClick={() => !isDir() && setOpen((v) => !v)}
          disabled={isDir()}
          class={cn(
            "mt-0.5 shrink-0 text-muted-foreground transition-transform",
            open() && "rotate-180",
            isDir() && "invisible",
          )}
          aria-label="Toggle diff"
        >
          <Icon icon={ArrowDown01Icon} size={11} strokeWidth={1.75} />
        </button>
        <Icon
          icon={IconComp()}
          size={13}
          strokeWidth={1.75}
          class="mt-0.5 shrink-0 text-muted-foreground"
        />
        <div class="min-w-0 flex-1">
          <div class="flex items-baseline gap-1.5 font-mono text-[11.5px]">
            <span class="truncate text-foreground">{basename(props.item.path)}</span>
            <Show when={isNew()}>
              <span class="text-[10px] text-emerald-600 dark:text-emerald-400">
                new
              </span>
            </Show>
          </div>
          <div class="truncate font-mono text-[10px] text-muted-foreground">
            {props.item.path}
          </div>
          <Show
            when={stats()}
            fallback={
              <div class="mt-0.5 text-[10px] text-muted-foreground">
                {props.item.description ?? "create directory"}
              </div>
            }
          >
            {(s) => (
              <div class="mt-0.5 flex items-center gap-2 text-[10px] tabular-nums">
                <span class="text-emerald-600 dark:text-emerald-400">
                  +{s().added}
                </span>
                <span class="text-destructive">−{s().removed}</span>
                <span class="text-muted-foreground">
                  {props.item.kind === "multi_edit" ? "multi-edit" : props.item.kind}
                </span>
              </div>
            )}
          </Show>
        </div>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          class="size-5 shrink-0 opacity-0 transition-opacity focus-visible:opacity-100 group-hover/row:opacity-100 group-focus-within/row:opacity-100"
          onClick={props.onReject}
          aria-label="Reject"
        >
          <Icon icon={Cancel01Icon} size={11} strokeWidth={1.75} />
        </Button>
      </div>
      <Show when={open() && !isDir()}>
        <div class="border-t border-border/40 bg-muted/20 px-2.5 py-2">
          <UnifiedDiffPreview
            original={props.item.originalContent}
            proposed={props.item.proposedContent}
          />
        </div>
      </Show>
    </li>
  );
}

function UnifiedDiffPreview(props: { original: string; proposed: string }) {
  const a = () => props.original.split("\n");
  const b = () => props.proposed.split("\n");
  const setA = () => new Set(a());
  const setB = () => new Set(b());

  const lines = () => {
    const sa = setA();
    const sb = setB();
    const result: Array<{ kind: "add" | "del" | "ctx"; text: string }> = [];
    for (const l of a()) if (!sb.has(l)) result.push({ kind: "del", text: l });
    for (const l of b()) if (!sa.has(l)) result.push({ kind: "add", text: l });
    return result;
  };

  return (
    <Show
      when={lines().length > 0}
      fallback={
        <div class="text-[11px] italic text-muted-foreground">
          no line-level changes
        </div>
      }
    >
      <div class="overflow-hidden rounded border border-border/40 font-mono text-[11px] leading-relaxed">
        <div class="max-h-72 overflow-auto">
          <For each={lines().slice(0, 80)}>
            {(l) => (
              <div
                class={cn(
                  "flex whitespace-pre",
                  l.kind === "add"
                    ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                    : "bg-destructive/10 text-destructive",
                )}
              >
                <span class="w-4 shrink-0 select-none px-1 text-center opacity-70">
                  {l.kind === "add" ? "+" : "-"}
                </span>
                <span class="min-w-0 flex-1 overflow-x-auto pr-2">
                  {l.text || " "}
                </span>
              </div>
            )}
          </For>
          <Show when={lines().length > 80}>
            <div class="px-2 py-1 text-[10px] italic text-muted-foreground">
              … {lines().length - 80} more changes
            </div>
          </Show>
        </div>
      </div>
    </Show>
  );
}
