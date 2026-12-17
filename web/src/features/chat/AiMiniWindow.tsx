import { cn } from "@/core/utils";
import type { PresenceState } from "@/lib/usePresence";
import { PlanDiffReview } from "@/features/chat/bridges";
import { useMiniWindowGeometry } from "@/features/chat/lib/useMiniWindowGeometry";
import type { JSX } from "@solidjs/web";

export type AiMiniWindowProps = {
  state: PresenceState;
  children?: JSX.Element;
};

const RESIZE_DIRS = ["n", "s", "w", "e", "nw", "ne", "sw", "se"] as const;

const RESIZE_HANDLE_CLASS: Record<string, string> = {
  n: "top-0 left-3 right-3 h-1.5 cursor-ns-resize",
  s: "bottom-0 left-3 right-3 h-1.5 cursor-ns-resize",
  w: "top-3 bottom-3 left-0 w-1.5 cursor-ew-resize",
  e: "top-3 bottom-3 right-0 w-1.5 cursor-ew-resize",
  nw: "top-0 left-0 size-3 cursor-nwse-resize",
  ne: "top-0 right-0 size-3 cursor-nesw-resize",
  sw: "bottom-0 left-0 size-3 cursor-nesw-resize",
  se: "bottom-0 right-0 size-3 cursor-nwse-resize",
};

export function AiMiniWindow(props: AiMiniWindowProps) {
  const geom = useMiniWindowGeometry();
  return (
    <div
      ref={geom.ref}
      data-ai-mini-window
      data-state={props.state}
      class={cn(
        "no-scrollbar-deep fixed z-40 flex flex-col overflow-hidden",
        "rounded-2xl border border-border/60 bg-card text-[12px]",
        "shadow-xl",
        "duration-200 ease-out",
        "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:slide-in-from-bottom-2",
        "data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=closed]:slide-out-to-bottom-2",
      )}
      onPointerDown={(event) => geom.onHeaderPointerDown(event)}
    >
      {RESIZE_DIRS.map((dir) => (
        <div
          aria-hidden="true"
          class={`absolute z-50 touch-none select-none ${RESIZE_HANDLE_CLASS[dir]}`}
          style={{ cursor: `${dir}-resize` }}
          onPointerDown={geom.startResize(dir)}
        />
      ))}
      {props.children}
      <PlanDiffReview queue={[]} />
    </div>
  );
}