import { describe, expect, it } from "vitest";
import type { PtyHandoffCheckpoint } from "@/modules/terminal/lib/ptyHandoff";
import { planParkedAdoption } from "./parked";
import type { SerializedNode, SerializedTab } from "./serialize";
import type { SpaceMeta, SpaceState } from "./store";

const INSTANCE = "inst-a";
const FROM = "remote-dev";

function space(id: string): SpaceMeta {
  return {
    id,
    name: id,
    root: null,
    env: { kind: "local" } as SpaceMeta["env"],
    hostWindowLabel: FROM,
    createdAt: 0,
    updatedAt: 0,
  } as SpaceMeta;
}

function terminal(
  leaves: Array<{ ptyId?: number; ptyInstance?: string }>,
): SerializedTab {
  const nodes: SerializedNode[] = leaves.map((leaf) => ({
    kind: "leaf",
    ...leaf,
  }));
  const tree: SerializedNode =
    nodes.length === 1
      ? nodes[0]
      : { kind: "split", dir: "row", children: nodes };
  return { kind: "terminal", tree };
}

function checkpoint(ptyId: number): PtyHandoffCheckpoint {
  return {
    ptyId,
    checkpoint: "10",
    cols: 80,
    rows: 24,
    attachToken: "1",
  };
}

function attachedPtyIds(tab: SerializedTab): Array<number | null> {
  if (tab.kind !== "terminal") return [];
  const walk = (node: SerializedNode): Array<number | null> =>
    node.kind === "leaf"
      ? [node.ptyAttachment?.ptyId ?? null]
      : node.children.flatMap(walk);
  return walk(tab.tree);
}

describe("planParkedAdoption", () => {
  it("stamps the saved leaves and leaves an unsaved PTY as an orphan", () => {
    const states = new Map<string, SpaceState>([
      [
        "s1",
        {
          tabs: [
            terminal([
              { ptyId: 1, ptyInstance: INSTANCE },
              { ptyId: 2, ptyInstance: INSTANCE },
            ]),
          ],
          activeTabIndex: 0,
        },
      ],
    ]);

    const plan = planParkedAdoption({
      spaces: [space("s1")],
      states,
      fromWindow: FROM,
      checkpoints: [1, 2, 3].map(checkpoint),
      ptyInstance: INSTANCE,
    });

    expect(plan.matchedPtyIds).toEqual([1, 2]);
    expect(plan.orphanPtyIds).toEqual([3]);
    expect(plan.perSpace).toHaveLength(1);
    expect(plan.perSpace[0].spaceId).toBe("s1");
    expect(plan.perSpace[0].tabs.flatMap(attachedPtyIds)).toEqual([1, 2]);
  });

  it("never claims a shell minted by another process instance", () => {
    const states = new Map<string, SpaceState>([
      [
        "s1",
        {
          tabs: [terminal([{ ptyId: 1, ptyInstance: "inst-old" }])],
          activeTabIndex: 0,
        },
      ],
    ]);

    const plan = planParkedAdoption({
      spaces: [space("s1")],
      states,
      fromWindow: FROM,
      checkpoints: [checkpoint(1)],
      ptyInstance: INSTANCE,
    });

    expect(plan.matchedPtyIds).toEqual([]);
    expect(plan.orphanPtyIds).toEqual([1]);
    expect(plan.perSpace[0].tabs.flatMap(attachedPtyIds)).toEqual([null]);
  });
});
