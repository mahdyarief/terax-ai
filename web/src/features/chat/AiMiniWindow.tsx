import { cn } from "@/core/utils";
import type { PresenceState } from "@/lib/usePresence";

export type AiMiniWindowProps = {
  state: PresenceState;
};

export function AiMiniWindow(props: AiMiniWindowProps) {
  return (
    <div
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
    />
  );
}