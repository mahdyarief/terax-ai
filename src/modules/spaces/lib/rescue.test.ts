import { describe, expect, it } from "vitest";
import type { PtyHandoffCheckpoint } from "@/modules/terminal/lib/ptyHandoff";
import { abandonRescue, mergeMissingSpaces, planRescue } from "./rescue";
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

describe("mergeMissingSpaces", () => {
  it("keeps the local list when disk knows nothing new", () => {
    const local = [space("s1")];
    expect(mergeMissingSpaces(local, [space("s1", "remote-x")])).toBe(local);
  });

  it("appends spaces only the disk knows about", () => {
    const result = mergeMissingSpaces(
      [space("s1")],
      [space("s1", "remote-x"), space("s2", "remote-x")],
    );
    expect(result.map((s) => s.id)).toEqual(["s1", "s2"]);
    // The local copy wins: its host is what this window last saw.
    expect(result[0].hostWindowLabel).toBe(FROM);
  });
});

describe("planRescue and spaces this window already shows", () => {
  it("does not load a space's saved tabs again when they are live here", () => {
    // The registry on disk can still name a dead relay as host after a
    // handoff to it rolled back: main kept the live tabs, and loading the
    // saved layout again would double them.
    const result = planRescue({
      spaces: [space("s1"), space("s2")],
      states: statesFor({
        s1: [terminal([{ ptyId: 4, ptyInstance: INSTANCE }])],
        s2: [terminal([{ ptyId: 5, ptyInstance: INSTANCE }])],
      }),
      fromWindow: FROM,
      checkpoints: [checkpoint(5)],
      ptyInstance: INSTANCE,
      liveSpaceIds: new Set(["s1"]),
    });
    expect(result.perSpace).toEqual([
      { spaceId: "s1", tabs: [], leafPtyIds: [] },
      {
        spaceId: "s2",
        tabs: [terminal([{ ptyId: 5, ptyInstance: INSTANCE }])],
        leafPtyIds: [5],
      },
    ]);
    expect(result.orphanPtyIds).toEqual([]);
  });

  it("still keeps a frozen shell of a live space, as an orphan", () => {
    const result = planRescue({
      spaces: [space("s1")],
      states: statesFor({
        s1: [terminal([{ ptyId: 4, ptyInstance: INSTANCE }])],
      }),
      fromWindow: FROM,
      checkpoints: [checkpoint(4)],
      ptyInstance: INSTANCE,
      liveSpaceIds: new Set(["s1"]),
    });
    expect(result.perSpace).toEqual([{ spaceId: "s1", tabs: [], leafPtyIds: [] }]);
    expect(result.orphanPtyIds).toEqual([4]);
  });
});

describe("abandonRescue", () => {
  it("drops replays, removes the tabs, gives the spaces back and reports", async () => {
    const calls: string[] = [];
    const reported: Array<[string, string | null]> = [];
    await abandonRescue({
      handoffId: "h1",
      error: new Error("pty_attach failed"),
      ptyIds: [4, 5],
      created: [
        { spaceId: "s1", tabIds: [10, 11] },
        { spaceId: "main-space", tabIds: [] },
      ],
      takenSpaceIds: ["s1"],
      dropReplays: (ids) => calls.push(`drop:${ids.join(",")}`),
      detachTabs: (spaceId, tabIds) =>
        calls.push(`detach:${spaceId}:${tabIds.join(",")}`),
      giveBackSpace: (spaceId) => calls.push(`back:${spaceId}`),
      report: (handoffId, error) => {
        reported.push([handoffId, error]);
      },
    });
    expect(calls).toEqual(["drop:4,5", "detach:s1:10,11", "back:s1"]);
    expect(reported).toEqual([["h1", "pty_attach failed"]]);
  });

  it("still reports when a cleanup step throws", async () => {
    const reported: Array<string | null> = [];
    await abandonRescue({
      handoffId: "h1",
      error: "boom",
      ptyIds: [1],
      created: [{ spaceId: "s1", tabIds: [7] }],
      takenSpaceIds: ["s1"],
      dropReplays: () => {
        throw new Error("replays already gone");
      },
      detachTabs: () => {
        throw new Error("tabs already gone");
      },
      giveBackSpace: () => {
        throw new Error("space already gone");
      },
      report: (_handoffId, error) => {
        reported.push(error);
      },
    });
    expect(reported).toEqual(["boom"]);
  });

  it("keeps everything and reports success once main has committed", async () => {
    // After the commit the shells belong to main and the server can no longer
    // roll them back: removing the tabs would leave live shells nobody shows.
    const calls: string[] = [];
    const reported: Array<[string, string | null]> = [];
    await abandonRescue({
      handoffId: "h1",
      error: new Error("assign failed"),
      committed: true,
      ptyIds: [4],
      created: [{ spaceId: "s1", tabIds: [10] }],
      takenSpaceIds: ["s1"],
      dropReplays: (ids) => calls.push(`drop:${ids.join(",")}`),
      detachTabs: (spaceId) => calls.push(`detach:${spaceId}`),
      giveBackSpace: (spaceId) => calls.push(`back:${spaceId}`),
      report: (handoffId, error) => {
        reported.push([handoffId, error]);
      },
    });
    expect(calls).toEqual([]);
    expect(reported).toEqual([["h1", null]]);
  });
});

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

  it("keeps a shell opened after the last save as a live tab, not a closed one", () => {
    // The window closed inside the save debounce: its newest shell is not in
    // the saved layout. It must come back as an orphan tab of its own rather
    // than being dropped with the window.
    const result = plan(
      [space("s1")],
      statesFor({ s1: [terminal([{ ptyId: 1, ptyInstance: INSTANCE }])] }),
      [1, 7],
    );
    expect(result.perSpace[0].leafPtyIds).toEqual([1]);
    expect(result.orphanPtyIds).toEqual([7]);
  });
});
