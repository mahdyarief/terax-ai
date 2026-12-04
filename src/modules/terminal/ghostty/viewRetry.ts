/**
 * A pane's shell runs on the host whatever happens to the page: a dropped
 * link or a failed start must bring the pane back to that shell, not open a
 * new one beside it.
 */

/** Automatic tries before the pane shows its error (about a minute in all). */
const MAX_VIEW_RETRIES = 6;
const FIRST_DELAY_MS = 1000;
const MAX_DELAY_MS = 15_000;

/**
 * The running shell Retry shows again, or null when there is none and a new
 * one must open: the shell attached here, else the one the pane was to view.
 */
export function shellToView(s: {
  ptyId: number | null;
  shellExited: boolean;
  viewPtyId: number | null;
}): number | null {
  if (s.shellExited) return null;
  return s.ptyId ?? s.viewPtyId;
}

/** After a start failed: try viewing the shell again, or show the error. */
export function afterStartFailure(s: {
  viewPtyId: number | null;
  retries: number;
}): { kind: "retry"; delayMs: number } | { kind: "show-error" } {
  if (s.viewPtyId === null || s.retries >= MAX_VIEW_RETRIES)
    return { kind: "show-error" };
  return {
    kind: "retry",
    delayMs: Math.min(MAX_DELAY_MS, FIRST_DELAY_MS * 2 ** s.retries),
  };
}
