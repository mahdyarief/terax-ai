import { clampSplitRatio } from "@/features/tabs/splitView";
import {
  beginTerminalResizeInteraction,
  endTerminalResizeInteraction,
} from "@/core/terminalResizeInteraction";
import { onCleanup } from "solid-js";

export function SplitDivider(props: {
  ratio: number;
  surface: HTMLDivElement;
  onCommit: (next: number) => void;
  onReset: () => void;
}) {
  const token = {};
  let cleanup: (() => void) | null = null;
  const finish = () => {
    cleanup?.();
    cleanup = null;
    endTerminalResizeInteraction(token);
  };
  onCleanup(finish);

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    finish();
    beginTerminalResizeInteraction(token);
    let latest = clampSplitRatio(props.ratio);
    const surfaceEl = props.surface;
    const body = document.body.style;
    const prevCursor = body.cursor;
    const prevSelect = body.userSelect;
    body.cursor = "col-resize";
    body.userSelect = "none";
    const ratioAt = (clientX: number) => {
      const rect = surfaceEl?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return latest;
      return clampSplitRatio((clientX - rect.left) / rect.width);
    };
    const onMove = (ev: PointerEvent) => {
      latest = ratioAt(ev.clientX);
      surfaceEl?.style.setProperty("--terax-split", `${latest * 100}%`);
    };
    const onUp = () => {
      finish();
      props.onCommit(latest);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onUp, true);
    cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onUp, true);
      body.cursor = prevCursor;
      body.userSelect = prevSelect;
    };
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      props.onCommit(clampSplitRatio(props.ratio - 0.05));
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      props.onCommit(clampSplitRatio(props.ratio + 0.05));
    }
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize split view"
      aria-valuemin={20}
      aria-valuemax={80}
      aria-valuenow={Math.round(clampSplitRatio(props.ratio) * 100)}
      tabindex={0}
      title="Drag to resize · double-click to reset"
      class="group absolute inset-y-0 z-20 flex w-3 -translate-x-1/2 cursor-col-resize justify-center outline-none"
      style={{ left: "var(--terax-split, 50%)" }}
      onPointerDown={onPointerDown}
      onDblClick={() => props.onReset()}
      onKeyDown={onKeyDown}
    >
      <span class="h-full w-px bg-border transition-colors duration-[var(--dur-fast,150ms)] group-hover:bg-primary/50 group-focus-visible:bg-primary group-active:bg-primary" />
    </div>
  );
}