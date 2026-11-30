import { useSyncExternalStore } from "react";
import { writeToSession } from "./lib/terminalSessionApi";
import {
  isStickyCtrlArmed,
  setStickyCtrl,
  subscribeStickyCtrl,
} from "./lib/stickyCtrl";

/** Keys a phone keyboard lacks; Ctrl arms the next typed key. */
export const TERMINAL_KEYS: readonly { label: string; data: string | null }[] = [
  { label: "Esc", data: "\x1b" },
  { label: "Tab", data: "\t" },
  { label: "Ctrl", data: null },
  { label: "←", data: "\x1b[D" },
  { label: "↑", data: "\x1b[A" },
  { label: "↓", data: "\x1b[B" },
  { label: "→", data: "\x1b[C" },
];

/**
 * The phone's key row under a terminal. Buttons never take focus, so the
 * terminal input keeps the soft keyboard open while they are tapped.
 */
export function TerminalKeyBar({ leafId }: { leafId: number }) {
  const ctrl = useSyncExternalStore(
    subscribeStickyCtrl,
    isStickyCtrlArmed,
    () => false,
  );
  return (
    <div
      role="toolbar"
      aria-label="Terminal keys"
      className="flex shrink-0 items-center gap-1 overflow-x-auto border-t border-border bg-card px-1 py-1"
    >
      {TERMINAL_KEYS.map(({ label, data }) => (
        <button
          key={label}
          type="button"
          onPointerDown={(event) => event.preventDefault()}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (data === null) {
              setStickyCtrl(!ctrl);
              return;
            }
            setStickyCtrl(false);
            writeToSession(leafId, data);
          }}
          aria-pressed={data === null ? ctrl : undefined}
          className={`h-9 min-w-10 shrink-0 rounded px-2 font-mono text-xs ${
            data === null && ctrl
              ? "bg-primary text-primary-foreground"
              : "bg-background hover:bg-accent"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
