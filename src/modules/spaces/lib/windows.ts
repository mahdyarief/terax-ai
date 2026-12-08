export const SPACE_WINDOW_PREFIX = "space-";

export function spaceWindowLabel(spaceId: string): string {
  return `${SPACE_WINDOW_PREFIX}${spaceId}`;
}

/** Inverse of {@link spaceWindowLabel}; null for the "main" window. */
export function spaceIdFromWindowLabel(label: string): string | null {
  if (!label.startsWith(SPACE_WINDOW_PREFIX)) return null;
  const id = label.slice(SPACE_WINDOW_PREFIX.length);
  return id.length > 0 ? id : null;
}

/** Browser tabs of the full app use `remote-<device id>-<tab>` windows. */
export function isRemoteWindowLabel(label: string): boolean {
  return label.startsWith("remote-");
}

/** The paired device a browser tab's window belongs to, or null. */
export function relayDeviceId(label: string): string | null {
  if (!isRemoteWindowLabel(label)) return null;
  const device = label.slice("remote-".length).split("-")[0];
  return device || null;
}

/**
 * Windows that can bring a space hosted elsewhere back to themselves: the
 * desktop's main window, and a browser session, which is the only window a
 * person sees on a headless host.
 */
export function isHomeWindow(label: string): boolean {
  return label === "main" || isRemoteWindowLabel(label);
}

/** True for the window dedicated to one space (as opposed to "main"). */
export function isSpaceWindow(label: string): boolean {
  return spaceIdFromWindowLabel(label) !== null;
}

/**
 * Spaces this window lists in its switcher. Main is the hub and lists every
 * space (including ones hosted elsewhere, to focus or bring them back); a
 * space window is focused on its own space and lists only that one.
 */
export function visibleSpacesForWindow<
  T extends { id: string },
>(spaces: T[], windowLabel: string): T[] {
  const own = spaceIdFromWindowLabel(windowLabel);
  if (own === null) return spaces;
  return spaces.filter((s) => s.id === own);
}

/**
 * Where tabs that cannot travel with `spaceId` stay in `windowLabel`: the
 * first other space this window still hosts, or null when there is none.
 */
export function pickFallbackSpace<
  T extends { id: string; view?: string | null },
>(spaces: T[], spaceId: string, windowLabel: string): string | null {
  const other = spaces.find(
    (s) => s.id !== spaceId && (s.view ?? "main") === windowLabel,
  );
  return other?.id ?? null;
}

export type OpenInWindowPlan =
  | { kind: "focus"; windowLabel: string }
  | { kind: "open"; spaceId: string; from: string; to: string }
  | null;

export function planOpenInWindow(
  space: { spaceId: string; view: string | null | undefined },
  currentWindowLabel: string,
): OpenInWindowPlan {
  const host = space.view ?? "main";
  if (host !== currentWindowLabel) return { kind: "focus", windowLabel: host };
  if (currentWindowLabel !== "main") return null;
  return {
    kind: "open",
    spaceId: space.spaceId,
    from: currentWindowLabel,
    to: spaceWindowLabel(space.spaceId),
  };
}

/**
 * A space window exists for its one space: true once that space shows in
 * another window or is gone, so the window has nothing left to show. Checked
 * again right before an automatic close, since the space may have come back.
 */
export function ownSpaceShownElsewhere(
  windowLabel: string,
  spaces: readonly { id: string; view?: string | null }[],
): boolean {
  const own = spaceIdFromWindowLabel(windowLabel);
  if (own === null) return false;
  const space = spaces.find((s) => s.id === own);
  return !space || (space.view ?? "main") !== windowLabel;
}

/**
 * Main gives a space its own window only while another space stays to show:
 * an empty main would put every new tab in a space it does not show.
 */
export function canOpenInWindow(plan: { fallbackSpaceId: string | null }) {
  return plan.fallbackSpaceId !== null;
}

/**
 * The last shell of a window's last tab exited. A space window first closes
 * that tab in the store (it cannot drop its last tab locally), or main would
 * show the dead tab again when the space comes back.
 */
export function planLastShellExit(
  windowLabel: string,
): "close-window" | "close-tab-then-window" {
  return isSpaceWindow(windowLabel) ? "close-tab-then-window" : "close-window";
}
