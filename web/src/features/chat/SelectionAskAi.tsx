import { Kbd, KbdGroup } from "@/ui/kbd";
import { cn } from "@/core/utils";
import type { PresenceState } from "@/lib/usePresence";
import { createEffect, onCleanup } from "solid-js";

export type SelectionAskAiProps = {
  state: PresenceState;
  x: number;
  y: number;
  onAsk: () => void;
  onDismiss: () => void;
  shortcut?: string;
};

const W = 130;
const OFFSET = 32;

export function SelectionAskAi(props: SelectionAskAiProps) {
  const open = () => props.state === "open";
  const pos = { top: 0, left: 0 };
  if (open()) {
    pos.top = Math.max(8, props.y - OFFSET);
    pos.left = Math.max(
      8,
      Math.min(props.x - W / 2, window.innerWidth - W - 8),
    );
  }

  createEffect(
    () => open(),
    (isOpen) => {
      if (!isOpen) return;
      const onKey = (e: KeyboardEvent) => {
        if (e.key === "Escape") props.onDismiss();
      };
      document.addEventListener("keydown", onKey);
      onCleanup(() => document.removeEventListener("keydown", onKey));
    },
  );

  return (
    <div
      data-selection-ask-ai
      data-state={props.state}
      style={{ top: `${pos.top}px`, left: `${pos.left}px`, width: `${W}px` }}
      class={cn(
        "fixed z-50 duration-150 ease-out",
        "data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:slide-in-from-bottom-1",
        "data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=closed]:slide-out-to-bottom-1",
      )}
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          props.onAsk();
        }}
        class="flex h-7 w-full items-center justify-between gap-1.5 rounded-md border border-border/60 bg-card px-2 text-xs shadow-lg hover:border-border hover:bg-accent"
      >
        <span class="min-w-0 flex-1 truncate whitespace-nowrap">Ask Terax</span>
        <KbdGroup>
          <Kbd class="h-4 min-w-4 px-1 text-[10px]">{props.shortcut ?? ""}</Kbd>
        </KbdGroup>
      </button>
    </div>
  );
}