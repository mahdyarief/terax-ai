export { isHomeWindow, isRemoteWindowLabel } from "./handoff";
import type { SpaceMeta } from "./store";
import { selectHostedSpaces } from "./useSpaces";

export type RemoteSpacePlan =
  | { kind: "none" }
  | { kind: "take"; spaceIds: string[] }
  | { kind: "create"; name: string };

export type RemoteSpacesInput = {
  windowLabel: string;
  headless: boolean;
  deviceName: string | null;
};

/**
 * What a browser session does when it shows no space, so New Tab never lands
 * in a space nothing shows. A reloaded page needs nothing here: the store
 * still names it as its spaces' view.
 *
 * - Headless host (`--remote-serve`): nobody looks at the hidden main window,
 *   so the page shows main's spaces; their shells keep running.
 * - A desktop with a person at it: the browser makes a space of its own and
 *   leaves the desktop's spaces alone; they can still be brought over by hand.
 */
export function planRemoteSpaces(
  input: RemoteSpacesInput & { spaces: SpaceMeta[] },
): RemoteSpacePlan {
  const { spaces, windowLabel, headless, deviceName } = input;
  if (selectHostedSpaces(spaces, windowLabel).length > 0)
    return { kind: "none" };
  if (headless) {
    const fromMain = spaces
      .filter((s) => (s.hostWindowLabel ?? "main") === "main")
      .map((s) => s.id);
    if (fromMain.length > 0) return { kind: "take", spaceIds: fromMain };
  }
  return { kind: "create", name: deviceName ?? "Browser" };
}

/**
 * What a browser page should do now, asked again every time the spaces
 * registry changes (a page whose spaces all left gets main's again on a
 * headless host). Each space is asked for once until it arrives here, so a
 * registry write while the view changes does not ask again in a loop. A page
 * creates its own space only once.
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
      if (next.kind === "take") {
        const fresh = next.spaceIds.filter((id) => !requested.has(id));
        if (fresh.length === 0) return { kind: "none" };
        for (const id of fresh) requested.add(id);
        return { kind: "take", spaceIds: fresh };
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
