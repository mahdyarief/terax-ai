import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, onCleanup, Show } from "solid-js";

type View = "explorer" | "source-control";

/** Left sheet for /app/ on a phone (§8.2). */
export function RemoteDrawer(props: {
  open: boolean;
  onClose: () => void;
  view: View;
  onView: (view: View) => void;
  changedCount?: number;
  children: JSX.Element;
}) {
  let sheet!: HTMLDivElement;
  const [returnFocus, setReturnFocus] = createSignal<HTMLElement | null>(null);

  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      props.onClose();
      return;
    }
    if (event.key !== "Tab" || !sheet) return;
    const focusable = [
      ...sheet.querySelectorAll<HTMLElement>(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
      ),
    ].filter((el) => !el.hasAttribute("disabled") && el.offsetParent !== null);
    if (focusable.length === 0) {
      event.preventDefault();
      sheet.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === sheet)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  createEffect(() => props.open, () => {
    if (!props.open) {
      const previous = returnFocus();
      setReturnFocus(null);
      if (previous?.isConnected) previous.focus();
      return;
    }
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body)
      setReturnFocus(active);
    queueMicrotask(() => sheet?.focus());
  });

  if (typeof window !== "undefined") {
    window.addEventListener("keydown", onKey);
    onCleanup(() => window.removeEventListener("keydown", onKey));
  }

  return (
    <Show when={props.open}>
      <div class="fixed inset-0 z-40 flex">
        <div
          data-testid="remote-drawer-backdrop"
          class="absolute inset-0 bg-black/40"
          onClick={() => props.onClose()}
        />
        <div
          ref={sheet}
          role="dialog"
          aria-modal="true"
          aria-label="Sidebar"
          tabindex={-1}
          class="relative flex h-full w-[min(85vw,320px)] flex-col border-r border-border bg-card shadow-lg outline-none"
        >
          <div class="min-h-0 flex-1">{props.children}</div>
          <div class="flex shrink-0 items-stretch gap-1 border-t border-border/60 bg-foreground/[0.025] px-1.5 py-1">
            <button
              type="button"
              aria-label="Files"
              aria-pressed={props.view === "explorer" ? "true" : "false"}
              onClick={() => {
                props.onView("explorer");
                props.onClose();
              }}
              class="flex min-h-11 flex-1 cursor-pointer items-center justify-center rounded-md text-[11px] font-medium"
            >
              Files
            </button>
            <button
              type="button"
              aria-label="Git"
              aria-pressed={props.view === "source-control" ? "true" : "false"}
              onClick={() => {
                props.onView("source-control");
                props.onClose();
              }}
              class="flex min-h-11 flex-1 cursor-pointer items-center justify-center rounded-md text-[11px] font-medium"
            >
              Git
              <Show when={(props.changedCount ?? 0) > 0}>
                <span class="ml-1 text-[9px] tabular-nums text-muted-foreground">
                  {props.changedCount}
                </span>
              </Show>
            </button>
          </div>
        </div>
      </div>
    </Show>
  );
}
