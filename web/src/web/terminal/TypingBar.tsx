import { createEffect, createSignal, For } from "solid-js";
import { composerKeyAction } from "./composer";
import { NO_MODS, type RowKeyCode, type StickyMods } from "./namedKey";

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

/**
 * Keys a phone keyboard does not have, plus a typing area. Ported from
 * React TypingBar. Enter sends, Shift+Enter adds a line; composition-safe.
 */
export function TypingBar(props: {
  onKey: (code: RowKeyCode) => void;
  onChar: (char: string) => void;
  onText: (text: string) => void;
  onInterrupt: () => void;
  mods: StickyMods;
  onMods: (next: StickyMods) => void;
}) {
  const [text, setText] = createSignal("");
  let area: HTMLTextAreaElement | undefined;
  createEffect(() => props.mods, () => {
    area?.focus();
  });
  const latched = () => props.mods.ctrl || props.mods.alt || props.mods.shift;

  const submit = () => {
    if (text().length > 0) props.onText(text());
    props.onKey("Enter");
    setText("");
    area?.focus();
  };

  return (
    <div class="min-w-0 border-t border-border bg-card">
      <div
        role="toolbar"
        aria-label="Terminal keys"
        class="flex min-w-0 flex-wrap items-center gap-1 px-1 py-1"
      >
        <For each={ROW}>
          {(button) => (
            <button
              type="button"
              aria-pressed={
                button.kind === "mod" ? (props.mods[button.mod] ? "true" : "false") : undefined
              }
              class={
                button.kind === "mod" && props.mods[button.mod]
                  ? "h-9 min-w-0 rounded bg-primary px-1.5 text-xs text-primary-foreground"
                  : "h-9 min-w-0 rounded bg-muted px-1.5 text-xs text-foreground hover:bg-accent"
              }
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => {
                if (button.kind === "mod") {
                  props.onMods({ ...props.mods, [button.mod]: !props.mods[button.mod] });
                } else if (button.kind === "interrupt") {
                  props.onInterrupt();
                } else {
                  props.onKey(button.code);
                }
              }}
            >
              {button.label}
            </button>
          )}
        </For>
      </div>
      <div
        class="flex min-w-0 items-start gap-2 px-2 pb-2"
        style={{ "padding-bottom": "max(0.5rem, env(safe-area-inset-bottom))" }}
      >
        <textarea
          ref={area}
          value={text()}
          rows={Math.min(6, Math.max(1, text().split("\n").length))}
          aria-label="Type a command"
          placeholder="Type a command, Enter to send"
          autocapitalize="none"
          autocomplete="off"
          autocorrect="off"
          spellcheck={false}
          onInput={(event) => setText(event.currentTarget.value)}
          onKeyDown={(event) => {
            const action = composerKeyAction(
              { key: event.key, shiftKey: event.shiftKey, composing: event.isComposing },
              text(),
              latched(),
            );
            if (!action) return;
            event.preventDefault();
            if (action.kind === "submit") submit();
            else if (action.kind === "char") props.onChar(action.char);
            else props.onKey(action.code);
          }}
          class="min-h-9 min-w-0 flex-1 resize-none rounded border border-border bg-background px-2 py-2 font-mono text-xs outline-none focus:border-primary"
        />
        <button
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={submit}
          class="h-9 shrink-0 rounded bg-primary px-3 text-xs text-primary-foreground"
        >
          Send
        </button>
      </div>
    </div>
  );
}

export { NO_MODS };
