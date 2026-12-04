import { afterEach, describe, expect, it } from "vitest";
import { setLivePtyInstance } from "./serialize";
import type { SpaceMeta, SpaceState } from "./store";
import { restoreHostedTabs, spacesForWindow } from "./useSpacesBoot";

describe("spacesForWindow", () => {
  it("boot only hydrates spaces hosted by this window", () => {
    const spaces = [
      { id: "a", hostWindowLabel: "main" },
      { id: "b", hostWindowLabel: "space-b" },
    ] as any;
    const hosted = spacesForWindow(spaces, "space-b");
    expect(hosted.map((s) => s.id)).toEqual(["b"]);
  });
});

describe("restoreHostedTabs", () => {
  afterEach(() => setLivePtyInstance(null));

  const alloc = () => {
    let next = 1;
    return () => next++;
  };
  const shellTab = (ptyId: number, ptyInstance: string): SpaceState => ({
    activeTabIndex: 0,
    tabs: [
      {
        kind: "terminal",
        tree: { kind: "leaf", cwd: "/w", ptyId, ptyInstance },
      } as SpaceState["tabs"][number],
    ],
  });
  const leafOf = (tab: unknown) =>
    (tab as { paneTree: { ptyAttachment?: { ptyId: number } } }).paneTree;

  it("a_reloaded_page_views_the_spaces_it_had", () => {
    setLivePtyInstance("run-1");
    const spaces = [
      { id: "a", hostWindowLabel: "remote-x" },
      { id: "b", hostWindowLabel: "main" },
    ] as SpaceMeta[];
    const states = new Map([
      ["a", shellTab(7, "run-1")],
      ["b", shellTab(8, "run-1")],
    ]);
    const { hosted, restored } = restoreHostedTabs(
      spaces,
      states,
      "remote-x",
      alloc(),
    );
    expect(hosted.map((s) => s.id)).toEqual(["a"]);
    expect(restored).toHaveLength(1);
    // The leaf views shell 7 again instead of spawning a new one.
    expect(leafOf(restored[0]).ptyAttachment?.ptyId).toBe(7);
  });

  it("a_space_is_rendered_once_from_the_store", () => {
    setLivePtyInstance("run-1");
    const spaces = [{ id: "a", hostWindowLabel: "remote-x" }] as SpaceMeta[];
    const states = new Map([["a", shellTab(7, "run-1")]]);
    expect(restoreHostedTabs(spaces, states, "main", alloc()).restored).toEqual(
      [],
    );
    expect(
      restoreHostedTabs(spaces, states, "remote-x", alloc()).restored,
    ).toHaveLength(1);
  });

  it("a_late_window_boots_from_the_store", () => {
    const states = new Map([["b", shellTab(9, "old-run")]]);
    // The move set the view before the window opened: it restores the tabs.
    const moved = restoreHostedTabs(
      [{ id: "b", hostWindowLabel: "space-b" }] as SpaceMeta[],
      states,
      "space-b",
      alloc(),
    );
    expect(moved.hosted.map((s) => s.id)).toEqual(["b"]);
    expect(moved.restored).toHaveLength(1);
    // A shell of an earlier run is gone, so that leaf spawns anew.
    expect(leafOf(moved.restored[0]).ptyAttachment).toBeUndefined();
    // Its label alone claims nothing: the store says who shows a space.
    const notMoved = restoreHostedTabs(
      [{ id: "b", hostWindowLabel: "main" }] as SpaceMeta[],
      states,
      "space-b",
      alloc(),
    );
    expect(notMoved.hosted).toEqual([]);
    expect(notMoved.restored).toEqual([]);
  });
});
