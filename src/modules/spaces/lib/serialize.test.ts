import { describe, expect, it } from "vitest";
import type { PaneNode } from "@/modules/terminal/lib/panes";
import type { Tab } from "@/modules/tabs/lib/useTabs";
import {
  hydrateTabs,
  isHandoffMovable,
  serializeTabsForStore,
  serializeTabsForHandoff,
  stampHandoffAttachments,
  type SerializedTab,
} from "./serialize";

function counter(start = 100): () => number {
  let n = start;
  return () => n++;
}

function leafIdsOf(node: PaneNode): number[] {
  return node.kind === "leaf" ? [node.id] : node.children.flatMap(leafIdsOf);
}

function term(over: Partial<Extract<Tab, { kind: "terminal" }>>): Tab {
  return {
    id: 1,
    kind: "terminal",
    spaceId: "s1",
    title: "shell",
    paneTree: { kind: "leaf", id: 2, cwd: "/a" },
    activeLeafId: 2,
    ...over,
  } as Tab;
}

describe("serializeTabsForStore", () => {
  it("lists every tab and marks the ones that stay in the window", () => {
    const tabs: Tab[] = [
      term({ id: 1 }),
      term({ id: 3, private: true }),
      {
        id: 5,
        kind: "git-diff",
        spaceId: "s1",
        title: "d",
        path: "/a/x",
        repoRoot: "/a",
        mode: "+",
        originalPath: null,
        preview: true,
      },
      {
        id: 7,
        kind: "editor",
        spaceId: "s1",
        title: "x",
        path: "/a/x.ts",
        dirty: false,
        preview: false,
      },
    ];
    const out = serializeTabsForStore(tabs);
    expect(out.map((t) => [t.kind, t.local === true])).toEqual([
      ["terminal", false],
      ["terminal", true],
      ["git-diff", true],
      ["editor", false],
    ]);
    // A private shell's panes name no PTY, so the monitor cannot attach.
    const [, privateTab] = serializeTabsForStore(tabs, {
      ptyIdForLeaf: () => 9,
      ptyInstance: "i",
    });
    expect(JSON.stringify(privateTab)).not.toContain("ptyId");
  });

  it("persists each tab's id, so the monitor can name it", () => {
    const out = serializeTabsForStore([term({ id: 41 })]);
    expect(out[0]).toMatchObject({ id: 41 });
  });

  it("carries ids in a handoff, which are process-wide now", () => {
    const out = serializeTabsForHandoff([term({ id: 41 })]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ id: 41 });
  });

  it("marks the active leaf in a split tree", () => {
    const tree: PaneNode = {
      kind: "split",
      id: 10,
      dir: "row",
      children: [
        { kind: "leaf", id: 11, cwd: "/a" },
        { kind: "leaf", id: 12, cwd: "/b" },
      ],
    };
    const [s] = serializeTabsForStore([term({ paneTree: tree, activeLeafId: 12 })]);
    const node = s as Extract<SerializedTab, { kind: "terminal" }>;
    expect(node.tree.kind).toBe("split");
    if (node.tree.kind === "split") {
      expect(node.tree.children[1]).toMatchObject({ cwd: "/b", active: true });
      expect(node.tree.children[0]).not.toHaveProperty("active");
    }
  });
});

describe("hydrateTabs", () => {
  it("keeps the shell a tab was opened with, and nothing for the default", () => {
    const shell = String.raw`C:\Program Files\Git\bin\bash.exe`;
    const [own, plain] = hydrateTabs(
      serializeTabsForStore([term({ shell }), term({})]),
      "s2",
      counter(),
    );
    expect(own.kind === "terminal" && own.shell).toBe(shell);
    expect(plain.kind === "terminal" && plain.shell).toBeUndefined();
    expect(serializeTabsForStore([term({})])[0]).not.toHaveProperty("shell");
  });

  it("round-trips structure, cwd, blocks and active leaf", () => {
    const tree: PaneNode = {
      kind: "split",
      id: 10,
      dir: "col",
      children: [
        { kind: "leaf", id: 11, cwd: "/a" },
        { kind: "leaf", id: 12, cwd: "/b" },
      ],
    };
    const tabs: Tab[] = [
      term({
        paneTree: tree,
        activeLeafId: 12,
        blocks: true,
        customTitle: "x",
      }),
    ];
    const serialized = serializeTabsForStore(tabs);
    const [restored] = hydrateTabs(serialized, "s2", counter());
    expect(restored.kind).toBe("terminal");
    if (restored.kind !== "terminal") return;

    expect(restored.spaceId).toBe("s2");
    expect(restored.cold).toBe(true);
    expect(restored.blocks).toBe(true);
    expect(restored.customTitle).toBe("x");
    expect(restored.paneTree.kind).toBe("split");

    const leaves = leafIdsOf(restored.paneTree);
    expect(new Set(leaves).size).toBe(2);
    expect(leaves).toContain(restored.activeLeafId);
    // active leaf was the second one, which carried /b
    expect(restored.cwd).toBe("/b");
  });

  it("keeps the sizes of a resized split, and drops ones that do not fit", () => {
    const tree = (sizes: unknown): PaneNode =>
      ({
        kind: "split",
        id: 10,
        dir: "row",
        children: [
          { kind: "leaf", id: 11 },
          { kind: "leaf", id: 12 },
        ],
        sizes,
      }) as PaneNode;
    const restore = (sizes: unknown) => {
      const [tab] = hydrateTabs(
        serializeTabsForStore([term({ paneTree: tree(sizes), activeLeafId: 11 })]),
        "s",
        counter(),
      );
      return tab.kind === "terminal" && tab.paneTree.kind === "split"
        ? tab.paneTree.sizes
        : "not a split";
    };
    expect(restore([70, 30])).toEqual([70, 30]);
    expect(restore(undefined)).toBeUndefined();
    expect(restore([70, 20, 10])).toBeUndefined();

    // A hand-edited or older file with bad sizes still restores the panes.
    const saved = serializeTabsForStore([term({ paneTree: tree(undefined) })]);
    const node = (saved[0] as { tree: { sizes?: unknown } }).tree;
    node.sizes = ["x", 1];
    const [tab] = hydrateTabs(saved, "s", counter());
    expect(tab.kind === "terminal" && tab.paneTree.kind).toBe("split");
    expect(
      tab.kind === "terminal" &&
        tab.paneTree.kind === "split" &&
        tab.paneTree.sizes,
    ).toBeUndefined();
  });

  it("keeps each tab's stored id and allocates fresh, unique leaf ids", () => {
    const tree: PaneNode = {
      kind: "split",
      id: 10,
      dir: "row",
      children: [
        { kind: "leaf", id: 11, cwd: "/a" },
        { kind: "leaf", id: 12, cwd: "/b" },
      ],
    };
    const serialized = serializeTabsForStore([
      term({ id: 1, paneTree: tree, activeLeafId: 11 }),
      term({ id: 2 }),
    ]);
    const restored = hydrateTabs(serialized, "s1", counter(100));

    expect(restored.map((t) => t.id)).toEqual([1, 2]);
    const ids: number[] = [];
    for (const t of restored) {
      if (t.kind === "terminal") ids.push(...leafIdsOf(t.paneTree));
    }
    expect(new Set(ids).size).toBe(ids.length);
    expect(Math.min(...ids)).toBeGreaterThanOrEqual(100);
    // A tab saved without an id still gets one.
    const [plain] = hydrateTabs(
      [{ kind: "editor", path: "/a" }],
      "s1",
      counter(500),
    );
    expect(plain.id).toBe(500);
  });

  it("returns empty for corrupted input without throwing", () => {
    expect(hydrateTabs([] as SerializedTab[], "s1", counter())).toEqual([]);
    expect(
      hydrateTabs(null as unknown as SerializedTab[], "s1", counter()),
    ).toEqual([]);
  });

  it("never writes a live leaf's stale PTY attachment", () => {
    const tab = term({
      paneTree: {
        kind: "leaf",
        id: 2,
        cwd: "/a",
        ptyAttachment: { ptyId: 41, checkpoint: "128", cols: 80, rows: 24 },
      },
    });
    const [serialized] = serializeTabsForStore([tab]);
    expect(JSON.stringify(serialized)).not.toContain("ptyAttachment");
    const [hydrated] = hydrateTabs([serialized], "s1", counter(), {
      keepPty: true,
    });
    expect(hydrated.kind === "terminal" && hydrated.cold).toBe(true);
  });

  it("drops PTY attachments when hydrating without keepPty", () => {
    const stamped = stampHandoffAttachments(serializeTabsForStore([term({})]), [
      { ptyId: 41, checkpoint: "128", cols: 80, rows: 24, attachToken: "5" },
    ]);
    const [hydrated] = hydrateTabs(stamped, "s1", counter());
    const leaf = hydrated.kind === "terminal" ? hydrated.paneTree : null;
    expect((leaf as { ptyAttachment?: unknown }).ptyAttachment).toBeUndefined();
  });

  it("clears a stale attachment from a leaf whose PTY id is null", () => {
    const serialized: SerializedTab[] = [
      {
        kind: "terminal",
        tree: {
          kind: "leaf",
          cwd: "/a",
          ptyAttachment: { ptyId: 9, checkpoint: "1", cols: 80, rows: 24 },
        },
      },
    ];
    const stamped = stampHandoffAttachments(serialized, [], [null]);
    expect(JSON.stringify(stamped)).not.toContain("ptyAttachment");
  });

  it("carries git views and clean editors in a handoff, not dirty editors", () => {
    const tabs: Tab[] = [
      {
        id: 1,
        kind: "git-diff",
        spaceId: "s1",
        title: "a.ts",
        path: "a.ts",
        repoRoot: "/r",
        mode: "+",
        originalPath: null,
        preview: false,
      },
      { id: 2, kind: "git-history", spaceId: "s1", title: "History", repoRoot: "/r" },
      {
        id: 3,
        kind: "git-commit-file",
        spaceId: "s1",
        title: "b.ts",
        repoRoot: "/r",
        sha: "abc123",
        shortSha: "abc",
        subject: "fix",
        path: "b.ts",
        originalPath: null,
      },
      { id: 4, kind: "editor", spaceId: "s1", title: "c", path: "/c", dirty: true, preview: false },
      { id: 5, kind: "editor", spaceId: "s1", title: "d", path: "/d", dirty: false, preview: false },
    ];
    expect(tabs.map(isHandoffMovable)).toEqual([true, true, true, false, true]);
    // The store lists git views and a dirty editor only as window-local.
    expect(serializeTabsForStore(tabs).map((t) => t.local === true)).toEqual([
      true,
      true,
      true,
      true,
      false,
    ]);
    const moved = serializeTabsForHandoff(tabs);
    expect(moved.map((t) => t.kind)).toEqual([
      "git-diff",
      "git-history",
      "git-commit-file",
      "editor",
    ]);
    const hydrated = hydrateTabs(moved, "s2", counter());
    expect(hydrated[0]).toMatchObject({ kind: "git-diff", spaceId: "s2", repoRoot: "/r", mode: "+" });
    expect(hydrated[2]).toMatchObject({ kind: "git-commit-file", sha: "abc123", subject: "fix" });
  });

  it("keeps legacy state cold when no PTY attachment exists", () => {
    const [serialized] = serializeTabsForStore([term({})]);
    const [hydrated] = hydrateTabs([serialized], "s1", counter());
    expect(hydrated.kind === "terminal" && hydrated.cold).toBe(true);
  });

  it("stamps prepared PTY checkpoints onto terminal leaves for handoff", () => {
    const serialized = serializeTabsForStore([term({})]);
    const stamped = stampHandoffAttachments(serialized, [
      { ptyId: 41, checkpoint: "128", cols: 80, rows: 24, attachToken: "5" },
    ]);
    const [hydrated] = hydrateTabs(stamped, "s1", counter(), {
      keepPty: true,
    });
    const leaf = hydrated.kind === "terminal" ? hydrated.paneTree : null;
    expect(leaf).toMatchObject({
      kind: "leaf",
      ptyAttachment: { ptyId: 41, checkpoint: "128", cols: 80, rows: 24 },
    });
    expect(hydrated.kind === "terminal" && hydrated.cold).toBe(false);
  });

  it("keeps cold leaves unattached when leaf PTY ids are known", () => {
    const serialized = serializeTabsForStore([term({})]);
    const stamped = stampHandoffAttachments(
      serialized,
      [
        { ptyId: 41, checkpoint: "128", cols: 80, rows: 24, attachToken: "5" },
      ],
      [null],
    );
    const [hydrated] = hydrateTabs(stamped, "s1", counter(), {
      keepPty: true,
    });
    const leaf = hydrated.kind === "terminal" ? hydrated.paneTree : null;
    expect(leaf).toMatchObject({ kind: "leaf" });
    expect((leaf as { ptyAttachment?: unknown }).ptyAttachment).toBeUndefined();
  });

  it("hydrates editor/preview/markdown as cold with derived titles", () => {
    const serialized: SerializedTab[] = [
      { kind: "editor", path: "/a/foo.ts" },
      { kind: "preview", url: "http://localhost:5173/x" },
      { kind: "markdown", path: "/a/README.md" },
    ];
    const out = hydrateTabs(serialized, "s1", counter());
    expect(out.every((t) => t.cold === true)).toBe(true);
    expect(out.map((t) => t.title)).toEqual([
      "foo.ts",
      "localhost:5173",
      "README.md",
    ]);
  });
});

describe("persisted leaf PTY ids", () => {
  const opts = { ptyIdForLeaf: () => 41, ptyInstance: "inst-a" };

  it("writes the leaf's shell for persistence only when asked", () => {
    const [plain] = serializeTabsForStore([term({})]);
    expect(JSON.stringify(plain)).not.toContain("ptyId");

    const [saved] = serializeTabsForStore([term({})], opts) as Extract<
      SerializedTab,
      { kind: "terminal" }
    >[];
    expect(saved.tree).toMatchObject({
      kind: "leaf",
      ptyId: 41,
      ptyInstance: "inst-a",
    });
  });

  it("never writes them for a handoff", () => {
    const [moved] = serializeTabsForHandoff([term({})]);
    expect(JSON.stringify(moved)).not.toContain("ptyId");
    expect(JSON.stringify(moved)).not.toContain("ptyInstance");
  });

  it("ignores them when hydrating, so a restore still spawns a shell", () => {
    const saved = serializeTabsForStore([term({})], opts);
    const [hydrated] = hydrateTabs(saved, "s1", counter());
    const leaf = hydrated.kind === "terminal" ? hydrated.paneTree : null;
    expect((leaf as { ptyId?: unknown }).ptyId).toBeUndefined();
    expect((leaf as { ptyAttachment?: unknown }).ptyAttachment).toBeUndefined();
    expect(hydrated.kind === "terminal" && hydrated.cold).toBe(true);
  });

  it("keeps one id per leaf of a split tab", () => {
    const tree: PaneNode = {
      kind: "split",
      id: 10,
      dir: "row",
      children: [
        { kind: "leaf", id: 11, cwd: "/a" },
        { kind: "leaf", id: 12, cwd: "/b" },
      ],
    };
    const ids: Record<number, number> = { 11: 41, 12: 42 };
    const [saved] = serializeTabsForStore([term({ paneTree: tree, activeLeafId: 11 })], {
      ptyIdForLeaf: (leafId) => ids[leafId] ?? null,
      ptyInstance: "inst-a",
    }) as Extract<SerializedTab, { kind: "terminal" }>[];
    expect(saved.tree.kind).toBe("split");
    if (saved.tree.kind !== "split") return;
    expect(saved.tree.children[0]).toMatchObject({ ptyId: 41, ptyInstance: "inst-a" });
    expect(saved.tree.children[1]).toMatchObject({ ptyId: 42, ptyInstance: "inst-a" });
  });

  it("records a handed-over shell whose terminal has not started yet", () => {
    // A tab adopted in a handoff owns its PTY before its terminal mounts and
    // starts a session, so the session knows no PTY yet. Without the id a
    // rescue cannot match the leaf and spawns a duplicate shell.
    const tab = term({
      paneTree: {
        kind: "leaf",
        id: 2,
        cwd: "/a",
        ptyAttachment: { ptyId: 41, checkpoint: "128", cols: 80, rows: 24 },
      },
    });
    const [saved] = serializeTabsForStore([tab], {
      ptyIdForLeaf: () => null,
      ptyInstance: "inst-a",
    }) as Extract<SerializedTab, { kind: "terminal" }>[];
    expect(saved.tree).toMatchObject({ ptyId: 41, ptyInstance: "inst-a" });
    expect(JSON.stringify(saved)).not.toContain("ptyAttachment");
  });

  it("prefers the running session's shell over the handoff's", () => {
    const tab = term({
      paneTree: {
        kind: "leaf",
        id: 2,
        cwd: "/a",
        ptyAttachment: { ptyId: 41, checkpoint: "128", cols: 80, rows: 24 },
      },
    });
    const [saved] = serializeTabsForStore([tab], {
      ptyIdForLeaf: () => 57,
      ptyInstance: "inst-a",
    }) as Extract<SerializedTab, { kind: "terminal" }>[];
    expect(saved.tree).toMatchObject({ ptyId: 57 });
  });
});
