/**
 * The phone key row's Ctrl: a phone keyboard has none, so Ctrl is armed by a
 * tap and turns the next typed key into its control code (Ctrl then c is ^C).
 * Any key disarms it, so a stray tap never sticks.
 */
let armed = false;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function isStickyCtrlArmed(): boolean {
  return armed;
}

export function setStickyCtrl(next: boolean): void {
  if (armed === next) return;
  armed = next;
  notify();
}

export function subscribeStickyCtrl(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The bytes to send for a typed key while Ctrl may be armed. */
export function applyStickyCtrl(bytes: Uint8Array): Uint8Array {
  if (!armed) return bytes;
  setStickyCtrl(false);
  // `@`..`~` (letters included) map to 0x00..0x1f, as a real Ctrl does.
  if (bytes.length === 1 && bytes[0] >= 0x40 && bytes[0] <= 0x7e) {
    return Uint8Array.of(bytes[0] & 0x1f);
  }
  return bytes;
}
