import { KeyAction, type KeyEvent } from "@terax/ghostty-core/protocol";
import { buildKeyEvent, type KeyboardLike } from "./keyRouting";
import { KEY_MAP } from "./keyTable";

/** The phone key row's latched modifiers, applied to its next key. */
export type StickyMods = { ctrl: boolean; alt: boolean; shift: boolean };

export const NO_MODS: StickyMods = { ctrl: false, alt: false, shift: false };

/** The keys a phone key row offers, by their `KeyboardEvent.code`. */
export type RowKeyCode =
  | "Escape"
  | "Tab"
  | "Enter"
  | "Space"
  | "Backspace"
  | "Delete"
  | "ArrowLeft"
  | "ArrowUp"
  | "ArrowDown"
  | "ArrowRight";

/**
 * A key row button with modifiers, encoded by Ghostty as the desktop's real
 * key would be: Shift+Tab as a back-tab, Ctrl+← with its modifier, arrows in
 * the application cursor mode, Kitty sequences when the program asked.
 */
export function encodeRowKey(
  model: {
    encodeKey(event: KeyEvent): Uint8Array;
    kittyKeyboardFlags?(): number;
  },
  code: RowKeyCode,
  mods: StickyMods,
): Uint8Array {
  const name = code === "Space" ? " " : code;
  const event: KeyboardLike = {
    key: name,
    code,
    keyCode: 0,
    shiftKey: mods.shift,
    ctrlKey: mods.ctrl,
    altKey: mods.alt,
    metaKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    getModifierState: () => false,
  };
  return model.encodeKey(
    buildKeyEvent(
      event,
      KEY_MAP[code],
      KeyAction.PRESS,
      model.kittyKeyboardFlags?.() ?? 0,
    ),
  );
}

/**
 * A typed character under latched modifiers: Ctrl makes its control code
 * (`@`..`~`, letters included, as a real Ctrl does), Shift capitalises a
 * letter, and Alt sends Escape first, as a terminal's Meta does.
 */
export function applyStickyMods(
  bytes: Uint8Array,
  mods: StickyMods,
): Uint8Array {
  let out = bytes;
  if (out.length === 1) {
    let byte = out[0];
    if (mods.shift && byte >= 0x61 && byte <= 0x7a) byte -= 0x20;
    if (mods.ctrl && byte >= 0x40 && byte <= 0x7e) byte &= 0x1f;
    out = Uint8Array.of(byte);
  }
  return mods.alt ? Uint8Array.of(0x1b, ...out) : out;
}
