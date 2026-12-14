import { Show } from "solid-js";
import { cn } from "@/core/utils";

/** Which surface the remote device sees; mirrors the desktop pill geometry. */
export type RemoteMode = "desktop" | "monitor";

/**
 * The Monitor/App pill. Ported from React ModeSwitcher.
 * `isCoarsePointer` is injected by the caller (the desktop passes a
 * matchMedia-derived value; tests pass a literal) so this module needs
 * no window listener.
 */
export function ModeSwitcher(props: {
  mode: RemoteMode;
  onModeChange: (mode: RemoteMode) => void;
  isCoarsePointer?: boolean;
  class?: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Remote view"
      data-remote-mode={props.mode}
      data-coarse={props.isCoarsePointer ? "true" : undefined}
      class={cn(
        "flex items-center rounded-full bg-muted/60 p-0.5 text-[11px]",
        props.class,
      )}
    >
      <button
        type="button"
        role="radio"
        aria-checked={props.mode === "desktop" ? "true" : "false"}
        onClick={() => props.onModeChange("desktop")}
        class={props.mode === "desktop" ? "rounded-full bg-background px-2 py-0.5 font-medium shadow-xs" : "rounded-full px-2 py-0.5 text-muted-foreground hover:bg-background hover:text-foreground"}
      >
        App
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={props.mode === "monitor" ? "true" : "false"}
        onClick={() => props.onModeChange("monitor")}
        class={props.mode === "monitor" ? "rounded-full bg-background px-2 py-0.5 font-medium shadow-xs" : "rounded-full px-2 py-0.5 text-muted-foreground hover:bg-background hover:text-foreground"}
      >
        Monitor
      </button>
      <Show when={false}><span /></Show>
    </div>
  );
}

/** Return target for leaving the full app back to the monitor page. */
export function monitorHref(): string {
  return "/monitor";
}
