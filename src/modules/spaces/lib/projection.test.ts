import {
  applyCloseTabsPlan,
  planSingleTabClose,
  type Tab,
  type TerminalTab,
} from "@/modules/tabs/lib/useTabs";
import { removeLeaf, splitLeaf } from "@/modules/terminal/lib/panes";
import { describe, expect, it } from "vitest";
import {
  type PlanInput,
  planNextOp,
  projectStoreChange,
  type StoredState,
  type StoredTab,
} from "./projection";
import { serializeTabForStore } from "./serialize";

function term(id: number, over: Partial<TerminalTab> = {}): TerminalTab {
  return {
    id,
    kind: "terminal",
    spaceId: "s1",
    title: "shell",
    paneTree: { kind: "leaf", id: id * 10, cwd: "/a" },
    activeLeafId: id * 10,
    ...over,
  };
}

function editor(
  id: number,
  over: Partial<Extract<Tab, { kind: "editor" }>> = {},
): Tab {
  return {
    id,
    kind: "editor",
    spaceId: "s1",
    title: "a.rs",
    path: "/a/a.rs",
    dirty: false,
    preview: false,
    ...over,
  };
}

function stored(tabs: Tab[]): StoredTab[] {
  return tabs.map((t) => serializeTabForStore(t) as StoredTab);
}

function state(tabs: Tab[], activeTabIndex = 0): StoredState {
  return { tabs: stored(tabs), activeTabIndex };
}

function plan(over: Partial<PlanInput> & Pick<PlanInput, "base" | "local">) {
  return planNextOp({
    spaceId: "s1",
    activeTabId: null,
    localElsewhere: new Set(),
    departed: new Set(),
    skip: new Set(),
    storeSpaceOf: () => null,
    ...over,
  });
}

function counter(start = 1000): () => number {
  let n = start;
  return () => n++;
}

describe("planNextOp", () => {
  it("has nothing to send when the store already shows the window's tabs", () => {
    const tabs = [term(1), editor(2)];
    expect(
      plan({ base: state(tabs), local: stored(tabs), activeTabId: 1 }),
    ).toBeNull();
  });

  it("opens a new tab under the id the window already uses", () => {
    const next = plan({
      base: state([term(1)]),
      local: stored([term(1), editor(2)]),
    });
    expect(next).toEqual({
      spaceId: "s1",
      op: {
        op: "open",
        tab: expect.objectContaining({ id: 2, kind: "editor" }),
        activate: false,
      },
    });
  });

  it("closes what the window closed, but not a tab it moved or handed off", () => {
    const base = state([term(1), term(2), term(3)]);
    expect(plan({ base, local: stored([term(1), term(3)]) })?.op).toEqual({
      op: "close",
      tab_id: 2,
    });
    expect(
      plan({
        base,
        local: stored([term(1), term(3)]),
        localElsewhere: new Set([2]),
      }),
    ).toBeNull();
    expect(
      plan({ base, local: stored([term(1), term(3)]), departed: new Set([2]) }),
    ).toBeNull();
  });

  it("moves a tab the store holds in another space instead of opening a copy", () => {
    const next = plan({
      spaceId: "s2",
      base: state([]),
      local: stored([term(7, { spaceId: "s2" })]),
      storeSpaceOf: (id) => (id === 7 ? "s1" : null),
    });
    expect(next).toEqual({
      spaceId: "s1",
      op: { op: "moveToSpace", tab_id: 7, to_space: "s2", index: 0 },
    });
  });

  it("reorders to the window's order", () => {
    expect(
      plan({
        base: state([term(1), term(2)]),
        local: stored([term(2), term(1)]),
      })?.op,
    ).toEqual({ op: "reorder", tab_id: 2, index: 0 });
  });

  it("names a split and a closed pane by depth-first position", () => {
    const one = term(1);
    // A second split along the same direction adds a sibling, in the window
    // and in the store alike.
    // The window splits the focused pane and focuses the new one.
    const two = {
      ...one,
      paneTree: splitLeaf(one.paneTree, 10, 11, 12, "row"),
      activeLeafId: 12,
    };
    const three = {
      ...two,
      paneTree: splitLeaf(two.paneTree, 12, 13, 14, "row"),
      activeLeafId: 14,
    };
    expect(plan({ base: state([one]), local: stored([two]) })?.op).toEqual({
      op: "split",
      tab_id: 1,
      leaf: 0,
      dir: "row",
    });
    expect(plan({ base: state([two]), local: stored([three]) })?.op).toEqual({
      op: "split",
      tab_id: 1,
      leaf: 1,
      dir: "row",
    });
    // Panes of one row look alike: the one whose shell went is the one closed.
    const remaining = removeLeaf(three.paneTree, 12);
    if (!remaining) throw new Error("two panes remain");
    const fewer = { ...three, paneTree: remaining };
    const pty = { ptyIdForLeaf: (leaf: number) => leaf, ptyInstance: "i1" };
    const withPty = (tab: TerminalTab) =>
      serializeTabForStore(tab, pty) as StoredTab;
    expect(
      plan({
        base: { tabs: [withPty(three)], activeTabIndex: 0 },
        local: [withPty(fewer)],
      })?.op,
    ).toEqual({
      op: "closePane",
      tab_id: 1,
      leaf: 1,
    });
  });

  it("records a pane's shell and folder once the window knows them", () => {
    const tab = term(1);
    const base = state([tab]);
    const local = [
      serializeTabForStore(
        { ...tab, paneTree: { kind: "leaf", id: 10, cwd: "/a/src" } },
        { ptyIdForLeaf: () => 42, ptyInstance: "i1" },
      ) as StoredTab,
    ];
    expect(plan({ base, local })?.op).toEqual({
      op: "setLeaf",
      tab_id: 1,
      leaf: 0,
      pty_id: 42,
      pty_instance: "i1",
      cwd: "/a/src",
    });
    // A pane whose shell is not up yet clears nothing.
    expect(
      plan({
        base: { tabs: local, activeTabIndex: 0 },
        local: stored([
          { ...tab, paneTree: { kind: "leaf", id: 10, cwd: "/a/src" } },
        ]),
      }),
    ).toBeNull();
  });

  it("resizes, renames and patches in place", () => {
    const one = term(1);
    const split = {
      ...one,
      paneTree: splitLeaf(one.paneTree, 10, 11, 12, "row"),
    };
    const sized =
      split.paneTree.kind === "split"
        ? { ...split, paneTree: { ...split.paneTree, sizes: [70, 30] } }
        : split;
    expect(plan({ base: state([split]), local: stored([sized]) })?.op).toEqual({
      op: "resize",
      tab_id: 1,
      path: [],
      sizes: [70, 30],
    });
    expect(
      plan({
        base: state([one]),
        local: stored([{ ...one, customTitle: " build " }]),
      })?.op,
    ).toEqual({ op: "rename", tab_id: 1, title: "build" });
    expect(
      plan({
        base: state([editor(2, { preview: true })]),
        local: stored([editor(2, { dirty: true })]),
      })?.op,
    ).toEqual({
      op: "patch",
      tab_id: 2,
      fields: { preview: false, local: true },
    });
  });

  it("makes the window's active tab the space's active tab", () => {
    expect(
      plan({
        base: state([term(1), term(2)], 0),
        local: stored([term(1), term(2)]),
        activeTabId: 2,
      })?.op,
    ).toEqual({ op: "activate", tab_id: 2 });
  });

  it("leaves a tab the store refused alone", () => {
    expect(
      plan({
        base: state([term(1)]),
        local: stored([term(1), editor(2)]),
        skip: new Set([2]),
      }),
    ).toBeNull();
  });
});

describe("projectStoreChange", () => {
  const project = (
    tabs: Tab[],
    before: StoredState,
    after: StoredState,
    over: { activeId?: number; storeHas?: (id: number) => boolean } = {},
  ) =>
    projectStoreChange({
      tabs,
      spaceId: "s1",
      before,
      after,
      allocId: counter(),
      storeHas: over.storeHas ?? (() => false),
      departed: new Set(),
      activeId: over.activeId ?? tabs[0].id,
    });

  it("changes nothing for the reply to the window's own op", () => {
    const local = [term(1), editor(2)];
    expect(project(local, state([term(1)]), state(local))).toBeNull();
    expect(project([term(1)], state(local), state([term(1)]))).toBeNull();
  });

  it("a_close_applies_the_stores_active_tab", () => {
    // Another view closed the tab this window was on: the window follows the
    // store's choice, which `spaces_apply(Close)` made the way a local close
    // does (planSingleTabClose).
    const tabs = [term(1), term(2), term(3)];
    const after = state([term(1), term(3)], 0);
    const projected = project(tabs, state(tabs, 1), after, { activeId: 2 });
    expect(projected?.tabs.map((t) => t.id)).toEqual([1, 3]);
    expect(projected?.activeId).toBe(1);
    expect(projected?.disposeLeafIds).toEqual([20]);
    expect(planSingleTabClose(tabs, 2, 2)?.nextActiveId).toBe(1);
    expect(
      applyCloseTabsPlan(tabs, 1, { closeIds: [2], nextActiveId: 1 })?.tabs,
    ).toEqual(projected?.tabs);
  });

  it("does not dispose a dropped tab the store still holds elsewhere", () => {
    const tabs = [term(1), term(2)];
    const projected = project(tabs, state(tabs), state([term(1)]), {
      storeHas: (id) => id === 2,
    });
    expect(projected?.disposeLeafIds).toEqual([]);
  });

  it("hydrates a tab another view opened, cold, under the store's id", () => {
    const tabs = [term(1)];
    const projected = project(tabs, state(tabs), state([term(1), term(9)]));
    const added = projected?.tabs[1];
    expect(added).toMatchObject({
      id: 9,
      kind: "terminal",
      cold: true,
      spaceId: "s1",
    });
  });

  it("keeps each pane's terminal when another view changes the tree", () => {
    const one = term(1);
    const split = {
      ...one,
      paneTree: splitLeaf(one.paneTree, 10, 11, 12, "row"),
    };
    // The window shows two panes (leaves 10, 12); the store dropped the first.
    const projected = project([split], state([split]), {
      tabs: [
        {
          id: 1,
          kind: "terminal",
          tree: { kind: "leaf", cwd: "/a", active: true },
        },
      ],
      activeTabIndex: 0,
    });
    const tab = projected?.tabs[0] as TerminalTab;
    expect(tab.paneTree).toMatchObject({ kind: "leaf", id: 10 });
    expect(projected?.disposeLeafIds).toEqual([12]);
  });

  it("never hydrates a window-local tab another window left in the store", () => {
    const tabs = [term(1)];
    const after: StoredState = {
      tabs: [
        ...stored(tabs),
        { id: 5, kind: "ai-diff", title: "x", path: "/x", local: true },
      ],
      activeTabIndex: 0,
    };
    expect(project(tabs, state(tabs), after)).toBeNull();
  });
});
