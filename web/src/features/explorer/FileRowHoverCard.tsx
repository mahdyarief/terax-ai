import { cn } from "@/core/utils";
import { Popover } from "@kobalte/core/popover";
import { type Element, Show } from "solid-js";
import { createSignal, onCleanup } from "solid-js";

const ELLIPSIS = "\u2026";

export type GitStatusCode = "M" | "A" | "D" | "U" | "R";

const GIT_STATUS_LABEL: Record<GitStatusCode, string> = {
  M: "Modified",
  A: "Added",
  D: "Deleted",
  U: "Untracked",
  R: "Renamed",
};

const GIT_TEXT: Record<GitStatusCode, string> = {
  M: "text-amber-200/85",
  A: "text-[#73C991]/90",
  U: "text-[#73C991]/90",
  R: "text-sky-300/85",
  D: "text-rose-200/80",
};

export function truncateMiddle(value: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (value.length <= maxChars) return value;
  if (maxChars === 1) return ELLIPSIS;
  const keep = maxChars - 1;
  const head = Math.ceil(keep / 2);
  const tail = keep - head;
  return tail > 0
    ? `${value.slice(0, head)}${ELLIPSIS}${value.slice(-tail)}`
    : `${value.slice(0, head)}${ELLIPSIS}`;
}

export function gitStatusLabel(
  code: GitStatusCode | null | undefined,
): string | null {
  return code ? GIT_STATUS_LABEL[code] : null;
}

export function explorerGitTextClass(code: GitStatusCode): string {
  return GIT_TEXT[code];
}

export type FileRowHoverCardProps = {
  path: string;
  name: string;
  gitStatusCode?: GitStatusCode | null;
  gitignored?: boolean;
  onOpenFile: (path: string) => void;
  /**
   * Render prop receiving the trigger props so the row button itself becomes
   * the trigger (no wrapper element, matching React's `asChild`).
   */
  children: (triggerProps: Record<string, unknown>) => Element;
};

const OPEN_DELAY_MS = 350;
const CLOSE_DELAY_MS = 120;

export function FileRowHoverCard(props: FileRowHoverCardProps) {
  const status = () => gitStatusLabel(props.gitStatusCode ?? null);

  const [open, setOpen] = createSignal(false);
  let openTimer: ReturnType<typeof setTimeout> | undefined;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;

  const clearTimers = () => {
    if (openTimer) {
      clearTimeout(openTimer);
      openTimer = undefined;
    }
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = undefined;
    }
  };
  const scheduleOpen = () => {
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = undefined;
    }
    openTimer = setTimeout(() => {
      openTimer = undefined;
      setOpen(true);
    }, OPEN_DELAY_MS);
  };
  const scheduleClose = () => {
    if (openTimer) {
      clearTimeout(openTimer);
      openTimer = undefined;
    }
    closeTimer = setTimeout(() => {
      closeTimer = undefined;
      setOpen(false);
    }, CLOSE_DELAY_MS);
  };

  onCleanup(clearTimers);

  return (
    <Popover
      open={open()}
      onOpenChange={setOpen}
      placement="right-start"
      gutter={8}
      overflowPadding={8}
    >
      <Popover.Trigger
        as={props.children as (p: any) => Element}
        onPointerEnter={(e: PointerEvent) => {
          if (e.pointerType === "touch") return;
          scheduleOpen();
        }}
        onPointerLeave={() => scheduleClose()}
      />
      <Popover.Portal>
        <Popover.Content
          onPointerEnter={() => {
            clearTimers();
          }}
          onPointerLeave={() => scheduleClose()}
          class={cn(
            "z-50 w-72 max-w-[min(18rem,80vw)] origin-(--kb-popper-content-transform-origin) rounded-lg bg-popover p-2.5 text-sm text-popover-foreground shadow-lg ring-1 ring-foreground/5 outline-hidden duration-100 slide-in-from-left-2 dark:ring-foreground/10",
            "data-expanded:animate-in data-expanded:fade-in-0 data-expanded:zoom-in-95",
            "data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          )}
        >
          <div class="flex min-w-0 flex-col gap-1">
            <span class="truncate text-[13px] font-medium text-popover-foreground">
              {props.name}
            </span>
            <span
              class="truncate font-mono text-[11px] text-muted-foreground"
              title={props.path}
            >
              {truncateMiddle(props.path, 44)}
            </span>
            <div class="flex items-center gap-2 pt-0.5 text-[11px]">
              <Show when={status() && props.gitStatusCode}>
                <span
                  class={`inline-flex items-center gap-1 ${explorerGitTextClass(
                    props.gitStatusCode as GitStatusCode,
                  )}`}
                >
                  <span
                    class="size-1.5 rounded-full bg-current"
                    aria-hidden="true"
                  />
                  {status()}
                </span>
              </Show>
              <Show when={props.gitignored}>
                <span class="text-muted-foreground/70">Ignored</span>
              </Show>
              <button
                type="button"
                onClick={() => props.onOpenFile(props.path)}
                class="ml-auto shrink-0 rounded-sm border border-border px-2 py-0.5 text-[11px] text-popover-foreground hover:bg-accent"
              >
                Open
              </button>
            </div>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover>
  );
}
