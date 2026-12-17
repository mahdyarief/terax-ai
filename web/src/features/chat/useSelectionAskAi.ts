import { isTerminalSurfaceTarget } from "@/core/terminalSurfaceTarget";
import { createEffect, createSignal, onCleanup } from "solid-js";
import type { Accessor } from "solid-js";

export type AskPopup = { x: number; y: number };

export function useSelectionAskAi(params: {
  captureActiveSelection: () => string | null | undefined;
  askFromSelection: () => void;
}): {
  askPopup: Accessor<AskPopup | null>;
  setAskPopup: (value: AskPopup | null) => void;
  onAskFromSelection: () => void;
} {
  const [askPopup, setAskPopup] = createSignal<AskPopup | null>(null);

  createEffect(() => true, () => {
    const isInsideAi = (target: EventTarget | null) => {
      const el = target as HTMLElement | null;
      if (!el) return false;
      return !!(
        el.closest?.("[data-selection-ask-ai]") ||
        el.closest?.("[data-ai-input-bar]") ||
        el.closest?.("[data-ai-mini-window]")
      );
    };

    const onDown = (e: MouseEvent) => {
      if (isInsideAi(e.target)) return;
      setAskPopup(null);
    };
    const onUp = (e: MouseEvent) => {
      if (isInsideAi(e.target)) return;
      const el = e.target as HTMLElement | null;
      const inContentArea =
        isTerminalSurfaceTarget(e.target) || !!el?.closest?.(".cm-editor");
      if (!inContentArea) return;
      // Defer one tick so the terminal and CodeMirror finalize the selection.
      setTimeout(() => {
        const text = params.captureActiveSelection();
        if (text && text.trim().length > 0) {
          setAskPopup({ x: e.clientX, y: e.clientY });
        } else {
          setAskPopup(null);
        }
      }, 0);
    };

    document.addEventListener("mousedown", onDown);
    document.addEventListener("mouseup", onUp);
    onCleanup(() => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("mouseup", onUp);
    });
  });

  const onAskFromSelection = () => {
    params.askFromSelection();
    setAskPopup(null);
  };

  return { askPopup, setAskPopup, onAskFromSelection };
}