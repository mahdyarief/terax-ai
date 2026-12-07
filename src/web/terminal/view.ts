/**
 * How the monitor draws a host terminal on a small screen: pure decisions,
 * kept out of the component so they can be tested.
 */

/**
 * The smallest automatic scale: 11 CSS px text from the monitor's 13 px font.
 * A grid wider than that scrolls sideways instead of shrinking further.
 */
export const READING_SCALE_FLOOR = 11 / 13;
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 4;
export const ZOOM_KEY = "terax.monitor.zoom";

export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/** The grid fits the width down to the floor; the user's zoom applies on top. */
export function readingScale(
  viewportWidth: number,
  naturalWidth: number,
  zoom: number,
): number {
  if (!viewportWidth || !naturalWidth) return zoom;
  return (
    Math.max(READING_SCALE_FLOOR, Math.min(1, viewportWidth / naturalWidth)) *
    zoom
  );
}

/** A zoom saved on this device, or 1 when there is none or it is not a number. */
export function parseStoredZoom(raw: string | null): number {
  const zoom = raw === null ? Number.NaN : Number(raw);
  return Number.isFinite(zoom) && zoom > 0 ? clampZoom(zoom) : 1;
}

/** The cursor cell, in the scrolled viewport's CSS pixels. */
export type CursorSpan = { left: number; right: number };

/** The cursor column is (at least partly) on screen horizontally. */
export function cursorInView(
  cursor: CursorSpan,
  view: { scrollLeft: number; clientWidth: number },
): boolean {
  return (
    cursor.right > view.scrollLeft &&
    cursor.left < view.scrollLeft + view.clientWidth
  );
}

/**
 * Where to scroll so the cursor is on screen, or null to stay put: when it
 * already is, when nothing scrolls sideways, or when the user scrolled away
 * from it (`following` false), like the jump-to-bottom rule.
 */
export function followCursorScrollLeft(
  cursor: CursorSpan,
  view: { scrollLeft: number; clientWidth: number; scrollWidth: number },
  following: boolean,
): number | null {
  if (!following || view.scrollWidth <= view.clientWidth) return null;
  if (cursorInView(cursor, view)) return null;
  const centred = cursor.left - view.clientWidth / 2;
  return Math.round(
    Math.max(0, Math.min(view.scrollWidth - view.clientWidth, centred)),
  );
}

export type GridSize = { cols: number; rows: number };

/**
 * The size to send to the host for "Fit to this screen", or null to send
 * nothing: when there is no fit, when it was the last size sent, or when the
 * shell already has it (a reload, or the replay echoing our own resize).
 * Only viewport changes call this, never the replay's resize events, so the
 * monitor never answers another view's resize with one of its own.
 */
export function resizeToSend(
  fit: GridSize | null,
  lastSent: GridSize | null,
  current: GridSize | null,
): GridSize | null {
  if (!fit) return null;
  if (sameSize(fit, lastSent) || sameSize(fit, current)) return null;
  return { cols: fit.cols, rows: fit.rows };
}

export function sameSize(a: GridSize | null, b: GridSize | null): boolean {
  return a !== null && b !== null && a.cols === b.cols && a.rows === b.rows;
}

/**
 * What this device remembers about one shell for the Desktop | Mobile switch:
 * its size right before Mobile, and the phone size Mobile gave it.
 */
export type RememberedSizes = { desktop: GridSize; phone: GridSize };

/** Per PTY and per host (localStorage is per origin). */
export const sizesKey = (ptyId: number) => `terax.monitor.pty.${ptyId}`;

function gridSize(value: unknown): GridSize | null {
  if (!value || typeof value !== "object") return null;
  const { cols, rows } = value as Record<string, unknown>;
  return Number.isInteger(cols) &&
    Number.isInteger(rows) &&
    (cols as number) > 0 &&
    (rows as number) > 0
    ? { cols: cols as number, rows: rows as number }
    : null;
}

export function parseRememberedSizes(
  raw: string | null,
): RememberedSizes | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const desktop = gridSize(value?.desktop);
    const phone = gridSize(value?.phone);
    return desktop && phone ? { desktop, phone } : null;
  } catch {
    return null;
  }
}

/** The shell has the phone size this device gave it: show Mobile active. */
export function isMobileSize(
  current: GridSize | null,
  remembered: RememberedSizes | null,
): boolean {
  return remembered !== null && sameSize(current, remembered.phone);
}

/**
 * The desktop size to remember when switching to Mobile: the shell's size now,
 * unless it already has this device's phone size (then the older memory).
 */
export function desktopToRemember(
  current: GridSize,
  remembered: RememberedSizes | null,
): GridSize {
  return remembered && sameSize(current, remembered.phone)
    ? remembered.desktop
    : current;
}

/**
 * What "Desktop" sends: the remembered size while the shell still has this
 * device's phone size; otherwise `"view"`, the size the app's own view last
 * gave it, which the host knows; `"unknown"` when neither is known (the switch
 * is disabled rather than guess); null when there is nothing to undo.
 */
export function desktopRestore(
  current: GridSize | null,
  remembered: RememberedSizes | null,
  viewKnown: boolean,
): GridSize | "view" | "unknown" | null {
  if (remembered && sameSize(current, remembered.phone)) {
    return sameSize(current, remembered.desktop) ? null : remembered.desktop;
  }
  return viewKnown ? "view" : "unknown";
}

/**
 * Whole terminal lines for a swipe or wheel of `pendingPx` (positive toward
 * the newest lines), and the pixels left over for the next move.
 */
export function scrollbackStep(
  pendingPx: number,
  cellPx: number,
): { lines: number; rest: number } {
  if (!(cellPx > 0) || !Number.isFinite(pendingPx))
    return { lines: 0, rest: 0 };
  const lines = Math.trunc(pendingPx / cellPx);
  return { lines, rest: pendingPx - lines * cellPx };
}

/** Whether the zoomed drawing itself can still move `dy` pixels vertically. */
export function viewportCanScroll(
  dy: number,
  el: { scrollTop: number; clientHeight: number; scrollHeight: number },
): boolean {
  if (dy > 0) return el.scrollTop + el.clientHeight < el.scrollHeight - 1;
  if (dy < 0) return el.scrollTop > 0;
  return false;
}
