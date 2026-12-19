import { Show, createSignal, onCleanup, type Element } from "solid-js";

const ELLIPSIS = "\u2026";

export type GitStatusCode = "M" | "A" | "D" | "U" | "R";

const GIT_STATUS_LABEL: Record<GitStatusCode, string> = {
  M: "Modified",
  A: "Added",
  D: "Deleted",
  U: "Untracked",
  R: "Renamed",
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

export type FileRowHoverCardProps = {
  path: string;
  name: string;
  gitStatusCode?: GitStatusCode | null;
  gitignored?: boolean;
  onOpenFile: (path: string) => void;
  children: Element;
};

const OPEN_DELAY_MS = 350;
const CLOSE_DELAY_MS = 120;

export function FileRowHoverCard(props: FileRowHoverCardProps) {
  const [open, setOpen] = createSignal(false);
  let openTimer: number | undefined;
  let closeTimer: number | undefined;
  const clearTimers = () => {
    if (openTimer) window.clearTimeout(openTimer);
    if (closeTimer) window.clearTimeout(closeTimer);
  };
  onCleanup(clearTimers);
  const scheduleOpen = () => {
    if (closeTimer) window.clearTimeout(closeTimer);
    openTimer = window.setTimeout(() => setOpen(true), OPEN_DELAY_MS);
  };
  const scheduleClose = () => {
    if (openTimer) window.clearTimeout(openTimer);
    closeTimer = window.setTimeout(() => setOpen(false), CLOSE_DELAY_MS);
  };
  const status = () => gitStatusLabel(props.gitStatusCode ?? null);

  return (
    <span
      class="relative inline-block w-full"
      onPointerEnter={scheduleOpen}
      onPointerLeave={scheduleClose}
    >
      {props.children}
      <Show when={open()}>
        <span
          class="absolute left-full top-0 z-50 ml-2 w-72 max-w-[min(18rem,80vw)] rounded-lg border border-border bg-popover p-2.5 text-sm shadow-md"
          onPointerEnter={() => {
            if (closeTimer) window.clearTimeout(closeTimer);
          }}
          onPointerLeave={scheduleClose}
        >
          <span class="flex min-w-0 flex-col gap-1">
            <span class="truncate text-[13px] font-medium text-popover-foreground">
              {props.name}
            </span>
            <span
              class="truncate font-mono text-[11px] text-muted-foreground"
              title={props.path}
            >
              {truncateMiddle(props.path, 44)}
            </span>
            <span class="flex items-center gap-2 pt-0.5 text-[11px]">
              <Show when={status() && props.gitStatusCode}>
                <span class="inline-flex items-center gap-1">
                  <span class="size-1.5 rounded-full bg-current" aria-hidden="true" />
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
            </span>
          </span>
        </span>
      </Show>
    </span>
  );
}
