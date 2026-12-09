import type { RowKeyCode } from "@/modules/terminal/ghostty/input/namedKey";

/** What a key pressed in the typing area does. */
export type ComposerAction =
  /** Send the text (if any) and press Enter. */
  | { kind: "submit" }
  /** Press this key, with the latched modifiers. */
  | { kind: "key"; code: RowKeyCode }
  /** Type this character under the latched modifiers (Ctrl then c is ^C). */
  | { kind: "char"; char: string }
  /** Let the typing area handle the key. */
  | null;

/** Keys that go to the terminal while the typing area is empty, so shell
 * history, completion and full-screen programs work without the key row. */
const PASS_THROUGH: Record<string, RowKeyCode> = {
  Escape: "Escape",
  Tab: "Tab",
  ArrowUp: "ArrowUp",
  ArrowDown: "ArrowDown",
  ArrowLeft: "ArrowLeft",
  ArrowRight: "ArrowRight",
  Backspace: "Backspace",
};

export type ComposerKey = {
  key: string;
  shiftKey: boolean;
  composing: boolean;
};

/**
 * Enter sends the line and presses Enter; Shift+Enter starts a new line.
 * With nothing typed, editing and cursor keys reach the terminal instead,
 * and a latched modifier turns the next character into a key combination.
 */
export function composerKeyAction(
  event: ComposerKey,
  text: string,
  latched: boolean,
): ComposerAction {
  if (event.composing) return null;
  if (event.key === "Enter") return event.shiftKey ? null : { kind: "submit" };
  if (text.length > 0) return null;
  if (latched && event.key.length === 1) {
    return { kind: "char", char: event.key };
  }
  const code = PASS_THROUGH[event.key];
  return code ? { kind: "key", code } : null;
}
