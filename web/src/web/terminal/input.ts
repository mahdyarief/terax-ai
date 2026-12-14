import { buildKeyEvent } from "@/features/terminal/ghostty/input/keyRouting";
import { KEY_MAP } from "@/features/terminal/ghostty/input/keyTable";
import { encodeTerminalPaste } from "@/features/terminal/ghostty/input/terminalInputEncoding";
import type { AdaptedGhosttyTerminalModel } from "@/features/terminal/ghostty/AdaptedGhosttyTerminalModel";
import { KeyAction } from "@terax/ghostty-core/protocol";

const encoder = new TextEncoder();
const MODE_BRACKETED_PASTE = 2004;

/**
 * A key press, encoded by Ghostty's own encoder. Ported from React input.ts.
 * A soft keyboard often reports `Unidentified` with no code; its text is sent
 * as plain bytes instead.
 */
export function encodeKeydown(
  model: AdaptedGhosttyTerminalModel,
  event: KeyboardEvent,
  options: { ctrl?: boolean; alt?: boolean } = {},
): Uint8Array | null {
  const key = KEY_MAP[event.code];
  if (key === undefined) {
    return event.key.length === 1 ? encoder.encode(event.key) : null;
  }
  const source: KeyboardEvent = {
    ...event,
    ctrlKey: event.ctrlKey || options.ctrl === true,
    altKey: event.altKey || options.alt === true,
  };
  const flags = model.kittyKeyboardFlags();
  const data = buildKeyEvent(
    source,
    key,
    KeyAction.PRESS,
    flags,
    event.key.length === 1 ? event.key : undefined,
  );
  const encoded = model.encodeKey(data);
  return encoded.byteLength > 0 ? encoded : null;
}

/** A paste as the application expects it, bracketed when it asked for that. */
export function encodePaste(
  model: AdaptedGhosttyTerminalModel,
  text: string,
): Uint8Array {
  return encoder.encode(
    encodeTerminalPaste(text, model.mode(MODE_BRACKETED_PASTE)),
  );
}
