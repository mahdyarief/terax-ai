import {
  NO_MODS,
  type RowKeyCode,
  type StickyMods,
} from "@/modules/terminal/ghostty/input/namedKey";
import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import {
  leafGridSelection,
  pasteIntoSession,
  pressRowKey,
  writeToSession,
} from "./lib/terminalSessionApi";
import {
  readTerminalClipboard,
  writeTerminalClipboard,
} from "./lib/terminalClipboard";
import {
  getStickyMods,
  setStickyMods,
  subscribeStickyMods,
} from "./lib/stickyMods";

/**
 * Keys a phone keyboard lacks. Ctrl, Alt and Shift latch and combine on the
 * next key, from this row or typed (Shift then Tab, Ctrl then c).
 */
export const TERMINAL_KEYS: readonly (
  | { label: string; code: RowKeyCode }
  | { label: string; mod: keyof StickyMods }
  | { label: string; data: string }
)[] = [
  { label: "Esc", code: "Escape" },
  { label: "Tab", code: "Tab" },
  { label: "Ctrl", mod: "ctrl" },
  { label: "Alt", mod: "alt" },
  { label: "Shift", mod: "shift" },
  { label: "^C", data: "\x03" },
  { label: "←", code: "ArrowLeft" },
  { label: "↑", code: "ArrowUp" },
  { label: "↓", code: "ArrowDown" },
  { label: "→", code: "ArrowRight" },
  { label: "⏎", code: "Enter" },
  { label: "Space", code: "Space" },
  { label: "⌫", code: "Backspace" },
  { label: "Del", code: "Delete" },
];

const KEY_CLASS =
  "h-9 min-w-10 shrink-0 rounded px-2 font-mono text-xs bg-background hover:bg-accent";

/**
 * The phone's key row under a terminal. Buttons never take focus, so the
 * terminal input keeps the soft keyboard open while they are tapped.
 */
export function TerminalKeyBar({ leafId }: { leafId: number }) {
  const mods = useSyncExternalStore(
    subscribeStickyMods,
    getStickyMods,
    () => NO_MODS,
  );
  return (
    <div
      role="toolbar"
      aria-label="Terminal keys"
      className="flex shrink-0 items-center gap-1 overflow-x-auto border-t border-border bg-card px-1 py-1"
    >
      {TERMINAL_KEYS.map((key) => {
        const on = "mod" in key && mods[key.mod];
        return (
          <button
            key={key.label}
            type="button"
            onPointerDown={(event) => event.preventDefault()}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              if ("mod" in key) {
                setStickyMods({ ...mods, [key.mod]: !mods[key.mod] });
                return;
              }
              setStickyMods(NO_MODS);
              if ("code" in key) pressRowKey(leafId, key.code, mods);
              else writeToSession(leafId, key.data);
            }}
            aria-pressed={"mod" in key ? on : undefined}
            className={`h-9 min-w-10 shrink-0 rounded px-2 font-mono text-xs ${
              on
                ? "bg-primary text-primary-foreground"
                : "bg-background hover:bg-accent"
            }`}
          >
            {key.label}
          </button>
        );
      })}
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
