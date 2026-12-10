import { afterEach, describe, expect, it } from "vitest";
import { setLivePtyInstance } from "./serialize";
import type { SpaceMeta, SpaceState } from "./store";
import { restoreHostedTabs, spacesForWindow } from "./useSpacesBoot";

describe("spacesForWindow", () => {
  it("boot only hydrates spaces hosted by this window", () => {
    const spaces = [
      { id: "a", view: "main" },
      { id: "b", view: "space-b" },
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
  const shellTab = (
    ptyId: number,
    ptyInstance: string,
    session?: { agent: "claude"; sessionId: string },
  ): SpaceState => ({
    activeTabIndex: 0,
    tabs: [
      {
        kind: "terminal",
        tree: {
          kind: "leaf",
          cwd: "/w",
          ptyId,
          ptyInstance,
          ...(session && { session }),
        },
      } as SpaceState["tabs"][number],
    ],
  });
  const leafOf = (tab: unknown) =>
    (tab as { paneTree: { ptyAttachment?: { ptyId: number } } }).paneTree;

  it("a_reloaded_page_views_the_spaces_it_had", () => {
    setLivePtyInstance("run-1");
    const spaces = [
      { id: "a", view: "remote-x" },
      { id: "b", view: "main" },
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

  it("a_re_attached_leaf_resumes_nothing_because_its_shell_never_stopped", () => {
    setLivePtyInstance("host-run-1");
    const session = { agent: "claude" as const, sessionId: "abc-123" };
    const states = new Map([["a", shellTab(7, "host-run-1", session)]]);
    const { restored } = restoreHostedTabs(
      [{ id: "a", view: "main" }] as SpaceMeta[],
      states,
      "main",
      alloc(),
    );
    const leaf = leafOf(restored[0]) as {
      ptyAttachment?: { ptyId: number };
      resume?: unknown;
    };
    // The host still owns shell 7: the leaf views it, and no resume line is
    // typed into a conversation that never ended.
    expect(leaf.ptyAttachment?.ptyId).toBe(7);
    expect(leaf.resume).toBeUndefined();

    // A shell of an earlier host run is gone, so that leaf resumes instead.
    const gone = new Map([["a", shellTab(7, "older-host-run", session)]]);
    const respawned = restoreHostedTabs(
      [{ id: "a", view: "main" }] as SpaceMeta[],
      gone,
      "main",
      alloc(),
    ).restored[0];
    const fresh = leafOf(respawned) as {
      ptyAttachment?: { ptyId: number };
      resume?: unknown;
    };
    expect(fresh.ptyAttachment).toBeUndefined();
    expect(fresh.resume).toEqual(session);
  });

  it("a_space_is_rendered_once_from_the_store", () => {
    setLivePtyInstance("run-1");
    const spaces = [{ id: "a", view: "remote-x" }] as SpaceMeta[];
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
      [{ id: "b", view: "space-b" }] as SpaceMeta[],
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
      [{ id: "b", view: "main" }] as SpaceMeta[],
      states,
      "space-b",
      alloc(),
    );
    expect(notMoved.hosted).toEqual([]);
    expect(notMoved.restored).toEqual([]);
  });
});
