import type { PtyHandoffCheckpoint } from "@/modules/terminal/lib/ptyHandoff";
import type { SerializedNode, SerializedTab } from "./serialize";
import type { SpaceMeta, SpaceState } from "./store";

export type RescueSpacePlan = {
  spaceId: string;
  tabs: SerializedTab[];
  /** One entry per serialized terminal leaf, in the order `adoptTabs` walks. */
  leafPtyIds: Array<number | null>;
};

export type RescuePlan = {
  perSpace: RescueSpacePlan[];
  /** Frozen PTYs no saved leaf claimed; each becomes a recovered terminal. */
  orphanPtyIds: number[];
};

function leafNodes(
  node: SerializedNode,
): Array<Extract<SerializedNode, { kind: "leaf" }>> {
  if (node.kind === "leaf") return [node];
  return node.children.flatMap(leafNodes);
}

/**
 * What `main` adopts when a relay is about to close.
 *
 * A saved leaf names its shell by PTY id *and* the process instance that
 * minted it: ids restart at 1 in every process, so a stale id must never claim
 * somebody else's shell. Each PTY belongs to at most one leaf, and the first
 * leaf in tab order wins; the rest stay orphans.
 */
export function planRescue(input: {
  spaces: SpaceMeta[];
  states: Map<string, SpaceState>;
  fromWindow: string;
  checkpoints: PtyHandoffCheckpoint[];
  ptyInstance: string;
}): RescuePlan {
  const { spaces, states, fromWindow, checkpoints, ptyInstance } = input;
  const checkpointIds = new Set(checkpoints.map((checkpoint) => checkpoint.ptyId));
  const claimed = new Set<number>();
  const perSpace: RescueSpacePlan[] = [];

  for (const space of spaces) {
    if ((space.hostWindowLabel ?? "main") !== fromWindow) continue;
    const tabs = states.get(space.id)?.tabs ?? [];
    const leafPtyIds: Array<number | null> = [];
    for (const tab of tabs) {
      if (tab.kind !== "terminal") continue;
      for (const leaf of leafNodes(tab.tree)) {
        const ptyId = leaf.ptyId;
        const claim =
          typeof ptyId === "number" &&
          leaf.ptyInstance === ptyInstance &&
          checkpointIds.has(ptyId) &&
          !claimed.has(ptyId)
            ? ptyId
            : null;
        if (claim !== null) claimed.add(claim);
        leafPtyIds.push(claim);
      }
    }
    perSpace.push({ spaceId: space.id, tabs, leafPtyIds });
  }

  const orphanPtyIds = checkpoints
    .map((checkpoint) => checkpoint.ptyId)
    .filter((ptyId) => !claimed.has(ptyId));
  return { perSpace, orphanPtyIds };
}
