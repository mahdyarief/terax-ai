import type {
  RowKeyCode,
  StickyMods,
} from "@/modules/terminal/ghostty/input/namedKey";
import { useEffect, useRef, useState } from "react";
import { composerKeyAction } from "./composer";

type RowButton =
  | { kind: "key"; code: RowKeyCode; label: string }
  | { kind: "mod"; mod: keyof StickyMods; label: string }
  | { kind: "interrupt"; label: string };

const ROW: RowButton[] = [
  { kind: "key", code: "Escape", label: "Esc" },
  { kind: "key", code: "Tab", label: "Tab" },
  { kind: "mod", mod: "ctrl", label: "Ctrl" },
  { kind: "mod", mod: "alt", label: "Alt" },
  { kind: "mod", mod: "shift", label: "Shift" },
  { kind: "interrupt", label: "^C" },
  { kind: "key", code: "ArrowLeft", label: "←" },
  { kind: "key", code: "ArrowUp", label: "↑" },
  { kind: "key", code: "ArrowDown", label: "↓" },
  { kind: "key", code: "ArrowRight", label: "→" },
  { kind: "key", code: "Enter", label: "Enter" },
  { kind: "key", code: "Space", label: "Space" },
  { kind: "key", code: "Backspace", label: "⌫" },
  { kind: "key", code: "Delete", label: "Del" },
];

type Props = {
  /** Presses a key with the latched modifiers, then releases them. */
  onKey: (code: RowKeyCode) => void;
  /** Types a character with the latched modifiers, then releases them. */
  onChar: (char: string) => void;
  /** Sends the text as one write (bracketed when the program asked). */
  onText: (text: string) => void;
  onInterrupt: () => void;
  mods: StickyMods;
  onMods: (next: StickyMods) => void;
};

/**
 * Keys a phone keyboard does not have, and a typing area under them that is
 * always open while typing is on: Enter sends the line, Shift+Enter adds a
 * new one, and a paste lands in it like any text. Ctrl, Alt and Shift latch
 * and combine (Shift then Tab, Ctrl then ←, Ctrl then c) until the next key.
 */
export function TypingBar({
  onKey,
  onChar,
  onText,
  onInterrupt,
  mods,
  onMods,
}: Props) {
  const [text, setText] = useState("");
  const areaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    areaRef.current?.focus();
  }, []);

  const latched = mods.ctrl || mods.alt || mods.shift;

  const submit = () => {
    if (text.length > 0) onText(text);
    onKey("Enter");
    setText("");
    areaRef.current?.focus();
  };

  return (
    <div className="border-t border-border bg-card">
      {/* One row that swipes sideways, like /app's key bar on a phone. */}
      <div
        role="toolbar"
        aria-label="Terminal keys"
        className="flex touch-pan-x items-center gap-1 overflow-x-auto overscroll-x-contain px-1 py-1"
      >
        {ROW.map((button) => {
          const on = button.kind === "mod" && mods[button.mod];
          return (
            <button
              key={button.label}
              type="button"
              // Keep the typing area focused so a phone keyboard stays open.
              onPointerDown={(event) => event.preventDefault()}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                if (button.kind === "mod") {
                  onMods({ ...mods, [button.mod]: !mods[button.mod] });
                } else if (button.kind === "key") onKey(button.code);
                else onInterrupt();
              }}
              aria-pressed={button.kind === "mod" ? on : undefined}
              className={`h-9 min-w-10 shrink-0 rounded px-2 font-mono text-xs ${
                on
                  ? "bg-primary text-primary-foreground"
                  : "bg-background hover:bg-accent"
              }`}
            >
              {button.label}
            </button>
          );
        })}
      </div>
      <div className="flex items-end gap-2 px-2 pb-2">
        <textarea
          ref={areaRef}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            const action = composerKeyAction(
              {
                key: event.key,
                shiftKey: event.shiftKey,
                composing: event.nativeEvent.isComposing,
              },
              text,
              latched,
            );
            if (!action) return;
            event.preventDefault();
            if (action.kind === "submit") submit();
            else if (action.kind === "char") onChar(action.char);
            else onKey(action.code);
          }}
          rows={Math.min(6, Math.max(1, text.split("\n").length))}
          aria-label="Type a command"
          placeholder="Type a command, Enter to send"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="send"
          className="min-h-9 w-full resize-none rounded border border-border bg-background px-2 py-2 font-mono text-xs outline-none focus:border-primary"
        />
        <button
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={submit}
          className="h-9 shrink-0 rounded bg-primary px-3 text-xs text-primary-foreground"
        >
          Send
        </button>
      </div>
    </div>
  );
}
