import {
  applyStickyMods,
  NO_MODS,
  type StickyMods,
} from "@/modules/terminal/ghostty/input/namedKey";

/**
 * The phone key row's Ctrl, Alt and Shift: a phone keyboard has none, so each
 * is latched by a tap and they combine on the next key (Ctrl then c is ^C,
 * Shift then Tab a back-tab). Any key releases them, so a stray tap never
 * sticks.
 */
let mods: StickyMods = NO_MODS;
const listeners = new Set<() => void>();

export function getStickyMods(): StickyMods {
  return mods;
}

export function setStickyMods(next: StickyMods): void {
  if (
    next.ctrl === mods.ctrl &&
    next.alt === mods.alt &&
    next.shift === mods.shift
  ) {
    return;
  }
  mods = next;
  for (const listener of listeners) listener();
}

export function subscribeStickyMods(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The bytes to send for a typed key under the latched modifiers. */
export function applyLatchedMods(bytes: Uint8Array): Uint8Array {
  const latched = mods;
  if (!latched.ctrl && !latched.alt && !latched.shift) return bytes;
  setStickyMods(NO_MODS);
  return applyStickyMods(bytes, latched);
}
