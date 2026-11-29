export { isHomeWindow, isRemoteWindowLabel } from "./handoff";
import type { SpaceMeta } from "./store";
import { selectHostedSpaces } from "./useSpaces";

export type RemoteSpacePlan =
  | { kind: "none" }
  | { kind: "reclaim"; spaceIds: string[] }
  | { kind: "create"; name: string };

/**
 * What a browser session does when it hosts no space yet, so New Tab never
 * lands in a space nothing shows.
 *
 * - Headless host (`--remote-serve`): nobody looks at the hidden main window,
 *   so its spaces come over with their tabs and live terminals.
 * - A desktop with a person at it: the browser makes a space of its own and
 *   leaves the desktop's tabs alone; they can still be brought over by hand.
 */
export function planRemoteSpaces(input: {
  spaces: SpaceMeta[];
  windowLabel: string;
  headless: boolean;
  deviceName: string | null;
}): RemoteSpacePlan {
  const { spaces, windowLabel, headless, deviceName } = input;

  // A space that left this device (a rescue or the Monitor switcher) comes
  // back first, wherever it is now. A headless host also takes main's other
  // spaces, as before, without duplicating a returning one.
  const returning = spaces.filter((s) => s.returnTo === windowLabel);
  if (returning.length > 0) {
    const ids = new Set(returning.map((s) => s.id));
    if (headless) {
      for (const s of spaces) {
        if ((s.hostWindowLabel ?? "main") === "main") ids.add(s.id);
      }
    }
    return { kind: "reclaim", spaceIds: [...ids] };
  }

  if (selectHostedSpaces(spaces, windowLabel).length > 0) return { kind: "none" };
  if (headless) {
    const fromMain = spaces
      .filter((s) => (s.hostWindowLabel ?? "main") === "main")
      .map((s) => s.id);
    if (fromMain.length > 0) return { kind: "reclaim", spaceIds: fromMain };
  }
  return { kind: "create", name: deviceName ?? "Browser" };
}
