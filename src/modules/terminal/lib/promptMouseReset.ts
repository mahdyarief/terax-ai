/** Turns off every mouse tracking and encoding mode (DEC 9, 1000 to 1006, 1015). */
export const MOUSE_TRACKING_OFF = new TextEncoder().encode(
  "\x1b[?9l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1005l\x1b[?1006l\x1b[?1015l",
);

/**
 * True when a program left mouse tracking on and the shell is back at its
 * prompt: the program was killed before it could turn tracking off, and every
 * pointer move would now be typed into the prompt as text.
 *
 * `commandTracked` (the prompt ended and its shell reports when a command
 * starts) is what makes `commandRunning === false` mean "still at the prompt".
 * Without it a program started from this prompt may already own the mouse, so
 * the modes are left alone.
 */
export function mouseLeftOnAtPrompt(state: {
  commandRunning: boolean;
  commandTracked: boolean;
  mouseTracking: boolean;
}): boolean {
  return state.mouseTracking && state.commandTracked && !state.commandRunning;
}
