/**
 * True on a touch-first screen. Hover cards (the status bar's resource card
 * and the Monitor hint) need a tap there, since a finger never hovers.
 */
export function isCoarsePointer(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches
  );
}
