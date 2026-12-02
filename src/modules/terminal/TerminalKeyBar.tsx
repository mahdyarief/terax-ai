import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import {
  leafGridSelection,
  pasteIntoSession,
  writeToSession,
} from "./lib/terminalSessionApi";
import {
  readTerminalClipboard,
  writeTerminalClipboard,
} from "./lib/terminalClipboard";
import {
  isStickyCtrlArmed,
  setStickyCtrl,
  subscribeStickyCtrl,
} from "./lib/stickyCtrl";

/** Keys a phone keyboard lacks; Ctrl arms the next typed key. */
export const TERMINAL_KEYS: readonly { label: string; data: string | null }[] =
  [
    { label: "Esc", data: "\x1b" },
    { label: "Tab", data: "\t" },
    { label: "⇧Tab", data: "\x1b[Z" },
    { label: "Ctrl", data: null },
    { label: "^C", data: "\x03" },
    { label: "←", data: "\x1b[D" },
    { label: "↑", data: "\x1b[A" },
    { label: "↓", data: "\x1b[B" },
    { label: "→", data: "\x1b[C" },
    { label: "⏎", data: "\r" },
    { label: "Space", data: " " },
    { label: "⌫", data: "\x7f" },
    { label: "Del", data: "\x1b[3~" },
  ];

const KEY_CLASS =
  "h-9 min-w-10 shrink-0 rounded px-2 font-mono text-xs bg-background hover:bg-accent";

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
      {/* Ctrl+V in a shell is a literal-next key, not paste. */}
      <button
        type="button"
        title="Paste (Ctrl+V)"
        onPointerDown={(event) => event.preventDefault()}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          void readTerminalClipboard().then((text) => {
            if (!text) {
              toast.info("Nothing to paste");
              return;
            }
            pasteIntoSession(leafId, text);
          });
        }}
        className={KEY_CLASS}
      >
        Paste
      </button>
      {/* A phone has no Ctrl+C, and a long press only selects a word. */}
      <button
        type="button"
        title="Copy selection"
        onPointerDown={(event) => event.preventDefault()}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          const text = leafGridSelection(leafId);
          if (!text) {
            toast.info("Select text in the terminal first");
            return;
          }
          void writeTerminalClipboard(text)
            .then(() => toast.success("Copied"))
            .catch(() => toast.error("Could not copy to the clipboard"));
        }}
        className={KEY_CLASS}
      >
        Copy
      </button>
    </div>
  );
}
