import { describe, expect, it } from "vitest";
import type { PtyHandoffCheckpoint } from "@/modules/terminal/lib/ptyHandoff";
import { planRescue } from "./rescue";
import type { SerializedNode, SerializedTab } from "./serialize";
import type { SpaceMeta, SpaceState } from "./store";

const INSTANCE = "inst-a";
const FROM = "remote-dev";

function space(id: string, host: string = FROM): SpaceMeta {
  return {
    id,
    name: id,
    root: null,
    env: { kind: "local" } as SpaceMeta["env"],
    hostWindowLabel: host,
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

function statesFor(tabs: Record<string, SerializedTab[]>): Map<string, SpaceState> {
  return new Map(
    Object.entries(tabs).map(([id, value]) => [
      id,
      { tabs: value, activeTabIndex: 0 },
    ]),
  );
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

function plan(
  spaces: SpaceMeta[],
  states: Map<string, SpaceState>,
  checkpoints: number[],
) {
  return planRescue({
    spaces,
    states,
    fromWindow: FROM,
    checkpoints: checkpoints.map(checkpoint),
    ptyInstance: INSTANCE,
  });
}

describe("planRescue", () => {
  it("matches every saved leaf to its frozen PTY", () => {
    const result = plan(
      [space("s1"), space("s2")],
      statesFor({
        s1: [
          terminal([{ ptyId: 1, ptyInstance: INSTANCE }]),
          terminal([{ ptyId: 2, ptyInstance: INSTANCE }]),
        ],
        s2: [terminal([{ ptyId: 3, ptyInstance: INSTANCE }])],
      }),
      [1, 2, 3],
    );
    expect(result.perSpace.map((s) => s.spaceId)).toEqual(["s1", "s2"]);
    expect(result.perSpace.map((s) => s.leafPtyIds)).toEqual([[1, 2], [3]]);
    expect(result.orphanPtyIds).toEqual([]);
  });

  it("maps nothing for a leaf saved by another process", () => {
    const result = plan(
      [space("s1")],
      statesFor({ s1: [terminal([{ ptyId: 1, ptyInstance: "old" }])] }),
      [1],
    );
    expect(result.perSpace[0].leafPtyIds).toEqual([null]);
    expect(result.orphanPtyIds).toEqual([1]);
  });

  it("gives an id claimed twice to the first leaf only", () => {
    const result = plan(
      [space("s1")],
      statesFor({
        s1: [
          terminal([{ ptyId: 1, ptyInstance: INSTANCE }]),
          terminal([{ ptyId: 1, ptyInstance: INSTANCE }]),
        ],
      }),
      [1],
    );
    expect(result.perSpace[0].leafPtyIds).toEqual([1, null]);
    expect(result.orphanPtyIds).toEqual([]);
  });

  it("reports frozen PTYs that no leaf claims as orphans", () => {
    const result = plan(
      [space("s1")],
      statesFor({ s1: [terminal([{ ptyId: 1, ptyInstance: INSTANCE }])] }),
      [1, 2, 3],
    );
    expect(result.perSpace[0].leafPtyIds).toEqual([1]);
    expect(result.orphanPtyIds).toEqual([2, 3]);
  });

  it("keeps a relay's spaces when it has no frozen PTYs", () => {
    const result = plan(
      [space("s1"), space("other", "main")],
      statesFor({ s1: [terminal([{}])] }),
      [],
    );
    expect(result.perSpace.map((s) => s.spaceId)).toEqual(["s1"]);
    expect(result.perSpace[0].leafPtyIds).toEqual([null]);
    expect(result.orphanPtyIds).toEqual([]);
  });

  it("makes every frozen PTY an orphan when there is no saved space", () => {
    const result = plan([space("other", "main")], statesFor({}), [4, 5]);
    expect(result.perSpace).toEqual([]);
    expect(result.orphanPtyIds).toEqual([4, 5]);
  });
});
