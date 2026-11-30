export { isHomeWindow, isRemoteWindowLabel } from "./handoff";
import type { SpaceMeta } from "./store";
import { selectHostedSpaces } from "./useSpaces";

export type RemoteSpacePlan =
  | { kind: "none" }
  | { kind: "reclaim"; spaceIds: string[] }
  | { kind: "create"; name: string };

export type RemoteSpacesInput = {
  windowLabel: string;
  headless: boolean;
  deviceName: string | null;
};

/**
 * What a browser session does when it hosts no space yet, so New Tab never
 * lands in a space nothing shows.
 *
 * - Headless host (`--remote-serve`): nobody looks at the hidden main window,
 *   so its spaces come over with their tabs and live terminals.
 * - A desktop with a person at it: the browser makes a space of its own and
 *   leaves the desktop's tabs alone; they can still be brought over by hand.
 */
export function planRemoteSpaces(
  input: RemoteSpacesInput & { spaces: SpaceMeta[] },
): RemoteSpacePlan {
  const { spaces, windowLabel, headless, deviceName } = input;
  // Main's spaces a headless host hands out, except one parked there for
  // another device (it left that device for the Monitor or a rescue, and goes
  // back to it): two pages taking it would fight and roll the move back.
  const freeInMain = (s: SpaceMeta) =>
    (s.hostWindowLabel ?? "main") === "main" &&
    (!s.returnTo || s.returnTo === windowLabel);

  // A space that left this device (a rescue or the Monitor switcher) comes
  // back first, wherever it is now. A headless host also takes main's other
  // spaces, as before, without duplicating a returning one.
  const returning = spaces.filter((s) => s.returnTo === windowLabel);
  if (returning.length > 0) {
    const ids = new Set(returning.map((s) => s.id));
    if (headless) {
      for (const s of spaces) {
        if (freeInMain(s)) ids.add(s.id);
      }
    }
    return { kind: "reclaim", spaceIds: [...ids] };
  }

  if (selectHostedSpaces(spaces, windowLabel).length > 0) return { kind: "none" };
  if (headless) {
    const fromMain = spaces.filter(freeInMain).map((s) => s.id);
    if (fromMain.length > 0) return { kind: "reclaim", spaceIds: fromMain };
  }
  return { kind: "create", name: deviceName ?? "Browser" };
}

/**
 * What a browser page should do now, asked again every time the spaces
 * registry changes. A boot-time plan is not enough: a rescue lands after the
 * page has booted (the relay's spaces move to `main` and their `returnTo`
 * names this device), and a page that planned once would keep showing tabs
 * whose terminals now live elsewhere.
 *
 * Each space is asked for once, until it arrives here: a reclaim in flight is
 * not repeated, and one that failed (rolled back, or another device took the
 * space) is not retried by itself, since every rollback changes the registry
 * and would ask again in a loop. "Bring back" asks by hand. A space is asked
 * for again only after it arrived and later left. A page creates its own
 * space only once.
 */
export function createRemoteSpacesPlanner(input: RemoteSpacesInput): {
  plan: (spaces: SpaceMeta[]) => RemoteSpacePlan;
} {
  const requested = new Set<string>();
  let askedToCreate = false;
  return {
    plan(spaces) {
      for (const id of requested) {
        const space = spaces.find((candidate) => candidate.id === id);
        const hostedHere =
          (space?.hostWindowLabel ?? "main") === input.windowLabel;
        if (!space || hostedHere) {
          requested.delete(id);
        }
      }
      const next = planRemoteSpaces({ ...input, spaces });
      if (next.kind === "reclaim") {
        const fresh = next.spaceIds.filter((id) => !requested.has(id));
        if (fresh.length === 0) return { kind: "none" };
        for (const id of fresh) requested.add(id);
        return { kind: "reclaim", spaceIds: fresh };
      }
      if (next.kind === "create") {
        if (askedToCreate) return { kind: "none" };
        askedToCreate = true;
        return next;
      }
      return next;
    },
  };
}
