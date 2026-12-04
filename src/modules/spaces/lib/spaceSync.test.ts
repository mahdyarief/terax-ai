import type { Tab } from "@/modules/tabs/lib/useTabs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Projected, StoredTab, TabOp } from "./projection";

type Space = { tabs: StoredTab[]; activeTabIndex: number; rev: number };
const store = new Map<string, Space>();
const sent: Array<{ spaceId: string; op: TabOp; baseRev: number }> = [];
let conflictOnce = false;
let linkDownOnce = false;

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
      if (linkDownOnce) {
        linkDownOnce = false;
        throw new TypeError("The connection to Terax was lost.");
      }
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
      if (op.op === "moveToSpace") {
        const moving = space.tabs.find((t) => t.id === op.tab_id);
        space.tabs = space.tabs.filter((t) => t.id !== op.tab_id);
        const target = store.get(op.to_space);
        if (moving && target) {
          target.tabs.push(moving);
          target.rev += 1;
        }
      }
      if (op.op === "setLeaf") {
        // Single-leaf tabs only, which is all these tests use.
        const tab = space.tabs.find((t) => t.id === op.tab_id) as
          | { tree: Record<string, unknown> }
          | undefined;
        if (tab && op.leaf === 0 && op.pty_id !== undefined)
          tab.tree = {
            ...tab.tree,
            ptyId: op.pty_id,
            ptyInstance: op.pty_instance,
          };
      }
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
let instanceDown = false;
const leafPtys = new Map<number, number>();
vi.mock("@/modules/terminal/lib/ptyInstance", () => ({
  getPtyInstanceId: async () => {
    if (instanceDown) throw new TypeError("The connection to Terax was lost.");
    return "i1";
  },
}));
vi.mock("@/modules/terminal/lib/terminalSessionApi", () => ({
  ptyIdForLeaf: (leafId: number) => leafPtys.get(leafId) ?? null,
}));

const { SpaceSync } = await import("./spaceSync");
const setView = (spaceId: string, label: string) =>
  useSpaces.setState((s) => ({
    spaces: s.spaces.map((space) =>
      space.id === spaceId ? { ...space, view: label } : space,
    ),
  }));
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

function harness(initial: Tab[], activeId: number, windowLabel = "main") {
  let tabs = initial;
  const projections: Projected[] = [];
  const shown: Array<{ spaceId: string; ids: number[] }> = [];
  const released: string[] = [];
  let next = 5000;
  const sync = new SpaceSync({
    windowLabel,
    getTabs: () => tabs,
    getActiveId: () => activeId,
    allocId: () => next++,
    applyProjection: (p) => {
      projections.push(p);
      tabs = p.tabs;
    },
    showSpace: (spaceId, state) => {
      shown.push({ spaceId, ids: state.tabs.map((t) => t.id) });
      tabs = [...tabs, ...state.tabs.map((t) => ({ ...term(t.id), spaceId }))];
    },
    releaseSpace: (spaceId) => {
      released.push(spaceId);
      tabs = tabs.filter((t) => t.spaceId !== spaceId);
    },
  });
  return {
    sync,
    projections,
    shown,
    released,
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
  linkDownOnce = false;
  instanceDown = false;
  leafPtys.clear();
  useSpaces.setState({
    spaces: [
      {
        id: "s1",
        name: "one",
        root: null,
        env: { kind: "local" },
        view: "main",
        createdAt: 0,
        updatedAt: 0,
      },
    ],
  } as never);
});

describe("SpaceSync", () => {
  it("a_tab_moved_to_another_window_s_space_keeps_its_shell", async () => {
    useSpaces.setState((s) => ({
      spaces: [...s.spaces, { ...s.spaces[0], id: "s2", view: "space-s2" }],
    }));
    store.set("s1", {
      tabs: [
        { id: 1, kind: "terminal", tree: { kind: "leaf", active: true } },
        { id: 2, kind: "terminal", tree: { kind: "leaf" } },
      ],
      activeTabIndex: 0,
      rev: 1,
    });
    store.set("s2", { tabs: [], activeTabIndex: 0, rev: 1 });
    const h = harness([term(1), term(2)], 1);
    await h.sync.start();
    await h.sync.settled();

    await h.sync.moveTab(2, "s2");
    expect(sent.map((s) => s.op)).toEqual([
      { op: "moveToSpace", tab_id: 2, to_space: "s2" },
    ]);
    expect(store.get("s2")?.tabs.map((t) => t.id)).toEqual([2]);
    // It leaves this window, and its shell is the other window's to view.
    expect(h.tabs().map((t) => t.id)).toEqual([1]);
    const last = h.projections[h.projections.length - 1];
    expect(last?.disposeLeafIds).toEqual([]);
    expect(last?.releaseLeafIds).toEqual([20]);
  });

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

  it("an_op_lost_with_the_link_is_sent_again_without_another_change", async () => {
    store.set("s1", {
      tabs: [{ id: 1, kind: "terminal", tree: { kind: "leaf", active: true } }],
      activeTabIndex: 0,
      rev: 3,
    });
    const h = harness([term(1)], 1);
    await h.sync.start();
    await h.sync.settled();
    // The page's socket drops while the op is on its way; nothing else
    // changes afterwards, so only a retry can bring the store up to date.
    linkDownOnce = true;
    h.setTabs([term(1), term(2)]);
    h.sync.schedule();
    await h.sync.settled();
    expect(sent).toEqual([]);
    // Asking `settled` would schedule a run itself; only wait.
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(sent.map((s) => s.op.op)).toEqual(["open"]);
    expect(store.get("s1")?.tabs.map((t) => t.id)).toEqual([1, 2]);
    h.sync.stop();
  });

  it("a_page_that_booted_while_its_link_was_down_still_records_its_panes_shells", async () => {
    store.set("s1", {
      tabs: [{ id: 1, kind: "terminal", tree: { kind: "leaf", active: true } }],
      activeTabIndex: 0,
      rev: 1,
    });
    instanceDown = true;
    const h = harness([term(1)], 1);
    await h.sync.start();
    await h.sync.settled();
    // The link is back and the pane's shell starts: the store must learn it.
    instanceDown = false;
    leafPtys.set(10, 7);
    h.sync.schedule();
    await h.sync.settled();
    const stored = store.get("s1")?.tabs[0] as { tree: { ptyId?: number } };
    const tree = stored.tree;
    expect(tree.ptyId).toBe(7);
  });

  it("a_window_that_kept_leftovers_still_shows_its_space_when_it_comes_back", async () => {
    // The user cancelled the close guard: a private shell stayed behind in
    // the window while the space went back to main.
    store.set("s1", {
      tabs: [{ id: 1, kind: "terminal", tree: { kind: "leaf", ptyId: 7 } }],
      activeTabIndex: 0,
      rev: 4,
    });
    setView("s1", "main");
    const leftover = { ...term(9), private: true } as Tab;
    const h = harness([leftover], 9, "space-s1");
    await h.sync.start();
    setView("s1", "space-s1");
    h.sync.schedule();
    await h.sync.settled();
    expect(h.shown).toEqual([{ spaceId: "s1", ids: [1] }]);
  });

  it("a_space_window_s_last_tab_closed_by_its_shell_is_gone_from_the_store", async () => {
    // The last shell of a space window exited: the window closes, and main
    // must not reload a dead tab.
    store.set("s1", {
      tabs: [{ id: 1, kind: "terminal", tree: { kind: "leaf", active: true } }],
      activeTabIndex: 0,
      rev: 2,
    });
    setView("s1", "space-s1");
    const h = harness([term(1)], 1, "space-s1");
    await h.sync.start();
    await h.sync.closeTab(1);
    expect(sent.map((s) => s.op)).toEqual([{ op: "close", tab_id: 1 }]);
    expect(store.get("s1")?.tabs).toEqual([]);
    await h.sync.settled();
    // Nothing opens it again.
    expect(sent).toHaveLength(1);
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

  it("a_space_that_leaves_the_window_is_dropped_without_closing_its_shells", async () => {
    store.set("s1", {
      tabs: [{ id: 1, kind: "terminal", tree: { kind: "leaf", active: true } }],
      activeTabIndex: 0,
      rev: 1,
    });
    const h = harness([term(1)], 1);
    await h.sync.start();
    setView("s1", "space-s1");
    h.sync.schedule();
    await h.sync.settled();
    expect(h.released).toEqual(["s1"]);
    expect(h.tabs()).toEqual([]);
    expect(sent).toEqual([]);
    expect(store.get("s1")?.tabs.map((t) => t.id)).toEqual([1]);
  });

  it("two_windows_read_one_layout: a space moved here is rendered from the store", async () => {
    store.set("s1", {
      tabs: [
        { id: 1, kind: "terminal", tree: { kind: "leaf", ptyId: 7 } },
        { id: 2, kind: "terminal", tree: { kind: "leaf" } },
      ],
      activeTabIndex: 1,
      rev: 4,
    });
    setView("s1", "main");
    const h = harness([], 0, "space-s1");
    await h.sync.start();
    expect(h.shown).toEqual([]);
    setView("s1", "space-s1");
    h.sync.schedule();
    await h.sync.settled();
    expect(h.shown).toEqual([{ spaceId: "s1", ids: [1, 2] }]);
    // Showing the store's own tabs sends nothing back.
    expect(sent.filter((s) => s.op.op !== "activate")).toEqual([]);
  });

  it("a_space_taken_before_the_sync_starts_is_rendered_from_the_store", async () => {
    store.set("s1", {
      tabs: [{ id: 1, kind: "terminal", tree: { kind: "leaf", ptyId: 7 } }],
      activeTabIndex: 0,
      rev: 2,
    });
    // A new browser page takes main's space after boot restored nothing.
    setView("s1", "remote-a");
    const h = harness([], 0, "remote-a");
    await h.sync.start();
    await h.sync.settled();
    expect(h.shown).toEqual([{ spaceId: "s1", ids: [1] }]);
    expect(sent.filter((s) => s.op.op !== "activate")).toEqual([]);
  });
});
