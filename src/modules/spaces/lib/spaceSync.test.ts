import type { Tab } from "@/modules/tabs/lib/useTabs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Projected, StoredTab, TabOp } from "./projection";

type Space = { tabs: StoredTab[]; activeTabIndex: number; rev: number };
const store = new Map<string, Space>();
const sent: Array<{ spaceId: string; op: TabOp; baseRev: number }> = [];
let conflictOnce = false;

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    if (cmd === "spaces_load") {
      const states: Record<string, unknown> = {};
      const revs: Record<string, number> = {};
      for (const [id, s] of store) {
        states[id] = { tabs: s.tabs, activeTabIndex: s.activeTabIndex };
        revs[id] = s.rev;
      }
      return { states, revs };
    }
    if (cmd === "spaces_apply") {
      const spaceId = args.spaceId as string;
      const op = args.op as TabOp;
      const space = store.get(spaceId) ?? {
        tabs: [],
        activeTabIndex: 0,
        rev: 0,
      };
      if (conflictOnce || args.baseRev !== space.rev) {
        conflictOnce = false;
        throw { error: "conflict", rev: space.rev };
      }
      sent.push({ spaceId, op, baseRev: args.baseRev as number });
      if (op.op === "open") space.tabs.push(op.tab as StoredTab);
      if (op.op === "close")
        space.tabs = space.tabs.filter((t) => t.id !== op.tab_id);
      if (op.op === "activate") {
        space.activeTabIndex = space.tabs.findIndex((t) => t.id === op.tab_id);
      }
      space.rev += 1;
      store.set(spaceId, space);
      return {
        rev: space.rev,
        tabId: op.op === "open" ? op.tab.id : null,
        state: { tabs: space.tabs, activeTabIndex: space.activeTabIndex },
      };
    }
    throw new Error(`unexpected ${cmd}`);
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));
vi.mock("@/modules/terminal/lib/ptyInstance", () => ({
  getPtyInstanceId: async () => "i1",
}));
vi.mock("@/modules/terminal/lib/terminalSessionApi", () => ({
  ptyIdForLeaf: () => null,
}));

const { SpaceSync } = await import("./spaceSync");
const { useSpaces } = await import("./useSpaces");

function term(id: number): Tab {
  return {
    id,
    kind: "terminal",
    spaceId: "s1",
    title: "shell",
    paneTree: { kind: "leaf", id: id * 10 },
    activeLeafId: id * 10,
  };
}

function harness(initial: Tab[], activeId: number) {
  let tabs = initial;
  const projections: Projected[] = [];
  let next = 5000;
  const sync = new SpaceSync({
    windowLabel: "main",
    getTabs: () => tabs,
    getActiveId: () => activeId,
    allocId: () => next++,
    applyProjection: (p) => {
      projections.push(p);
      tabs = p.tabs;
    },
  });
  return {
    sync,
    projections,
    setTabs: (t: Tab[]) => {
      tabs = t;
    },
    tabs: () => tabs,
  };
}

beforeEach(() => {
  store.clear();
  sent.length = 0;
  conflictOnce = false;
  useSpaces.setState({
    spaces: [
      {
        id: "s1",
        name: "one",
        root: null,
        env: { kind: "local" },
        hostWindowLabel: "main",
        createdAt: 0,
        updatedAt: 0,
      },
    ],
  } as never);
});

describe("SpaceSync", () => {
  it("a_window_that_never_flushes_loses_nothing: a new tab is in the store once the op returns", async () => {
    store.set("s1", {
      tabs: [{ id: 1, kind: "terminal", tree: { kind: "leaf", active: true } }],
      activeTabIndex: 0,
      rev: 3,
    });
    const h = harness([term(1)], 1);
    await h.sync.start();
    await h.sync.settled();
    expect(sent).toEqual([]);

    h.setTabs([term(1), term(2)]);
    await h.sync.settled();
    expect(sent.map((s) => s.op.op)).toEqual(["open"]);
    expect(sent[0].baseRev).toBe(3);
    expect(store.get("s1")?.tabs.map((t) => t.id)).toEqual([1, 2]);
    // The reply to its own op changes nothing on screen.
    expect(h.projections).toEqual([]);
  });

  it("a stale base reloads the space, shows the other view's change, then sends again", async () => {
    store.set("s1", {
      tabs: [{ id: 1, kind: "terminal", tree: { kind: "leaf", active: true } }],
      activeTabIndex: 0,
      rev: 1,
    });
    const h = harness([term(1)], 1);
    await h.sync.start();
    // Another view opened tab 9 behind this window's back.
    const space = store.get("s1");
    if (!space) throw new Error("the space is stored");
    space.tabs.push({ id: 9, kind: "terminal", tree: { kind: "leaf" } });
    space.rev = 2;
    h.setTabs([term(1), term(2)]);
    await h.sync.settled();
    expect(h.projections).toHaveLength(1);
    expect(h.tabs().map((t) => t.id)).toEqual([1, 2, 9]);
    expect(
      store
        .get("s1")
        ?.tabs.map((t) => t.id)
        .sort(),
    ).toEqual([1, 2, 9]);
    expect(sent.every((s) => s.baseRev >= 2)).toBe(true);
  });

  it("does not close the tabs of a space whose tabs this window handed away", async () => {
    store.set("s1", {
      tabs: [{ id: 1, kind: "terminal", tree: { kind: "leaf", active: true } }],
      activeTabIndex: 0,
      rev: 1,
    });
    const h = harness([term(1)], 1);
    await h.sync.start();
    h.setTabs([]);
    await h.sync.settled();
    expect(sent).toEqual([]);
    expect(store.get("s1")?.tabs).toHaveLength(1);
  });
});
