/**
 * A window's tab list is a projection of the process's spaces store.
 *
 * Two pure halves, both keyed by tab id and by a leaf's depth-first position
 * (a stored leaf has no id; the window's leaf ids never leave the window):
 *
 * - {@link planNextOp}: the next `spaces_apply` op that brings the store's
 *   copy of a space one step closer to what the window shows. A user action
 *   changes the window's tabs at once (its callers need the new tab's id
 *   synchronously); the runner then sends ops until this returns null.
 * - {@link projectStoreChange}: applies what changed in the store between two
 *   states of a space (a reply, or another view's write) to the window's tabs.
 *   It applies only the store's own change, so a reply to the window's own op
 *   changes nothing and an edit the window has not sent yet is never undone.
 */

import type { Tab, TerminalTab } from "@/modules/tabs/lib/useTabs";
import {
  isLeaf,
  type PaneNode,
  type SplitDir,
  validSplitSizes,
} from "@/modules/terminal/lib/panes";
import {
  hydrateTabs,
  type SerializedNode,
  type SerializedTab,
} from "./serialize";

export type StoredTab = SerializedTab & { id: number };
export type StoredState = { tabs: StoredTab[]; activeTabIndex: number };

/** `spaces_apply`'s op, as `ops.rs` deserializes it. */
export type TabOp =
  | { op: "open"; tab: SerializedTab; activate?: boolean }
  | { op: "close"; tab_id: number }
  | { op: "split"; tab_id: number; leaf: number; dir: SplitDir }
  | { op: "closePane"; tab_id: number; leaf: number }
  | { op: "rename"; tab_id: number; title: string | null }
  | { op: "reorder"; tab_id: number; index: number }
  | { op: "activate"; tab_id: number; leaf?: number }
  | { op: "moveToSpace"; tab_id: number; to_space: string; index?: number }
  | { op: "resize"; tab_id: number; path: number[]; sizes: number[] }
  | {
      op: "setLeaf";
      tab_id: number;
      leaf: number;
      pty_id?: number;
      pty_instance?: string;
      cwd?: string;
    }
  | { op: "patch"; tab_id: number; fields: Record<string, unknown> };

export type PlannedOp = { spaceId: string; op: TabOp };

export type PlanInput = {
  spaceId: string;
  /** The store's copy of the space, as the last reply or load left it. */
  base: StoredState;
  /** The space's tabs as the window shows them, serialized for the store. */
  local: StoredTab[];
  /** The window's active tab, when it is in this space. */
  activeTabId: number | null;
  /** Tab ids the window shows in its other spaces. */
  localElsewhere: ReadonlySet<number>;
  /** Tabs this window handed to another one: not closed, not re-added. */
  departed: ReadonlySet<number>;
  /** Tabs the store refused once; left alone rather than retried forever. */
  skip: ReadonlySet<number>;
  /** The space the store holds a tab in, if any. */
  storeSpaceOf: (tabId: number) => string | null;
};

// ---------------------------------------------------------------------------
// Trees

type StoredLeaf = Extract<SerializedNode, { kind: "leaf" }>;

function leavesOf(node: SerializedNode): StoredLeaf[] {
  return node.kind === "leaf" ? [node] : node.children.flatMap(leavesOf);
}

function shapeOf(node: SerializedNode): string {
  return node.kind === "leaf"
    ? "L"
    : `${node.dir}(${node.children.map(shapeOf).join(",")})`;
}

/** The tree `ops.rs` makes when it splits the leaf at `target`. */
function splitShape(
  node: SerializedNode,
  target: number,
  dir: SplitDir,
): string {
  let seen = 0;
  const walk = (n: SerializedNode): SerializedNode => {
    if (n.kind === "leaf") {
      const here = seen++;
      return here === target
        ? { kind: "split", dir, children: [n, { kind: "leaf" }] }
        : n;
    }
    if (n.dir === dir) {
      // A direct leaf child of a split that already runs this way gains a
      // sibling, as the window's `splitLeaf` does.
      let at = seen;
      for (let i = 0; i < n.children.length; i++) {
        const child = n.children[i];
        if (child.kind === "leaf") {
          if (at === target) {
            seen += leavesOf(n).length;
            const children = [...n.children];
            children.splice(i + 1, 0, { kind: "leaf" });
            return { ...n, children };
          }
          at += 1;
        } else {
          at += leavesOf(child).length;
        }
      }
    }
    return { ...n, children: n.children.map(walk) };
  };
  return shapeOf(walk(node));
}

/** The tree `ops.rs` makes when it removes the leaf at `target`. */
function removeShape(node: SerializedNode, target: number): string | null {
  let seen = 0;
  let removed = false;
  const walk = (n: SerializedNode): SerializedNode | null => {
    if (n.kind === "leaf") {
      const here = seen++;
      if (here === target) {
        removed = true;
        return null;
      }
      return n;
    }
    const children = n.children
      .map(walk)
      .filter((c): c is SerializedNode => c !== null);
    if (children.length === 0) return null;
    if (children.length === 1) return children[0];
    return { ...n, children };
  };
  const out = walk(node);
  return removed && out ? shapeOf(out) : null;
}

function activeLeafIndex(node: SerializedNode): number {
  const i = leavesOf(node).findIndex((leaf) => leaf.active === true);
  return i < 0 ? 0 : i;
}

type SplitAt = { path: number[]; count: number; sizes?: number[] };

function splitsOf(node: SerializedNode, path: number[] = []): SplitAt[] {
  if (node.kind === "leaf") return [];
  return [
    { path, count: node.children.length, sizes: node.sizes },
    ...node.children.flatMap((child, i) => splitsOf(child, [...path, i])),
  ];
}

function evenSizes(count: number): number[] {
  return Array.from({ length: count }, () => 100 / count);
}

function sameSizes(
  a: number[] | undefined,
  b: number[] | undefined,
  count: number,
): boolean {
  const x = validSplitSizes(a, count) ? a : evenSizes(count);
  const y = validSplitSizes(b, count) ? b : evenSizes(count);
  return x.every((v, i) => Math.abs(v - y[i]) < 0.5);
}

// ---------------------------------------------------------------------------
// Tabs

function customTitleOf(tab: SerializedTab): string | null {
  if (tab.kind !== "terminal") return null;
  const t = tab.customTitle?.trim();
  return t ? t : null;
}

/** Everything about a tab that no op changes in place, as a stable key. */
function fixedKey(tab: SerializedTab): string {
  const {
    id: _id,
    kind: _kind,
    local: _local,
    ...rest
  } = tab as SerializedTab & Record<string, unknown>;
  const omit = new Set(["tree", "customTitle", "path", "preview"]);
  const entries = Object.entries(rest)
    .filter(([k, v]) => !omit.has(k) && v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return JSON.stringify(entries);
}

const PATH_KINDS = new Set(["editor", "markdown", "git-diff", "ai-diff"]);
const PREVIEW_KINDS = new Set(["editor", "git-diff"]);
const TEXT_KINDS = new Set(["editor", "markdown"]);

function patchFor(
  base: StoredTab,
  local: StoredTab,
): Record<string, unknown> | null {
  const fields: Record<string, unknown> = {};
  if (base.kind !== local.kind) fields.kind = local.kind;
  const lp = (local as { path?: string }).path;
  const bp = (base as { path?: string }).path;
  if (PATH_KINDS.has(local.kind) && lp !== undefined && lp !== bp)
    fields.path = lp;
  const lv = (local as { preview?: boolean }).preview === true;
  const bv = (base as { preview?: boolean }).preview === true;
  if (PREVIEW_KINDS.has(local.kind) && lv !== bv) fields.preview = lv;
  if ((local.local === true) !== (base.local === true))
    fields.local = local.local === true;
  return Object.keys(fields).length > 0 ? fields : null;
}

/** Ops that bring one stored tab to the window's; the first one, or null. */
function tabOp(base: StoredTab, local: StoredTab): TabOp | null {
  const tab_id = local.id;
  const sameFamily =
    base.kind === local.kind ||
    (TEXT_KINDS.has(base.kind) && TEXT_KINDS.has(local.kind));
  // What no op changes in place is changed by closing the stored copy; the
  // next plan opens the window's, under the same id.
  if (!sameFamily || fixedKey(base) !== fixedKey(local)) {
    return { op: "close", tab_id };
  }
  if (base.kind === "terminal" && local.kind === "terminal") {
    const bShape = shapeOf(base.tree);
    const lShape = shapeOf(local.tree);
    if (bShape !== lShape) {
      const bCount = leavesOf(base.tree).length;
      const lCount = leavesOf(local.tree).length;
      if (lCount === bCount + 1) {
        // The window splits its focused pane, so try that one first: two
        // panes of one row split the same way give the same shape.
        const first = activeLeafIndex(base.tree);
        const order = [
          first,
          ...Array.from({ length: bCount }, (_, i) => i).filter(
            (i) => i !== first,
          ),
        ];
        for (const leaf of order) {
          for (const dir of ["row", "col"] as const) {
            if (splitShape(base.tree, leaf, dir) === lShape) {
              return { op: "split", tab_id, leaf, dir };
            }
          }
        }
      }
      if (lCount === bCount - 1) {
        // Panes of one row look alike, so the pane that went is the one whose
        // shell the window no longer shows; failing that, the focused one.
        const bLeaves = leavesOf(base.tree);
        const lLeaves = leavesOf(local.tree);
        const fits = (gone: number) =>
          bLeaves
            .filter((_, i) => i !== gone)
            .reduce(
              (n, b, i) =>
                n +
                (b.ptyId !== undefined && b.ptyId === lLeaves[i]?.ptyId
                  ? 1
                  : 0),
              0,
            );
        const first = activeLeafIndex(base.tree);
        let best: number | null = null;
        for (let leaf = 0; leaf < bCount; leaf++) {
          if (removeShape(base.tree, leaf) !== lShape) continue;
          if (
            best === null ||
            fits(leaf) > fits(best) ||
            (fits(leaf) === fits(best) && leaf === first)
          ) {
            best = leaf;
          }
        }
        if (best !== null) return { op: "closePane", tab_id, leaf: best };
      }
      return { op: "close", tab_id };
    }
    const bSplits = splitsOf(base.tree);
    const lSplits = splitsOf(local.tree);
    for (let i = 0; i < lSplits.length; i++) {
      const l = lSplits[i];
      if (!sameSizes(bSplits[i]?.sizes, l.sizes, l.count)) {
        return {
          op: "resize",
          tab_id,
          path: l.path,
          sizes: validSplitSizes(l.sizes, l.count)
            ? l.sizes
            : evenSizes(l.count),
        };
      }
    }
    const bLeaves = leavesOf(base.tree);
    const lLeaves = leavesOf(local.tree);
    for (let leaf = 0; leaf < lLeaves.length; leaf++) {
      const l = lLeaves[leaf];
      const b = bLeaves[leaf];
      const op: Extract<TabOp, { op: "setLeaf" }> = {
        op: "setLeaf",
        tab_id,
        leaf,
      };
      if (
        l.ptyId !== undefined &&
        (l.ptyId !== b.ptyId || l.ptyInstance !== b.ptyInstance)
      ) {
        op.pty_id = l.ptyId;
        if (l.ptyInstance !== undefined) op.pty_instance = l.ptyInstance;
      }
      if (l.cwd !== undefined && l.cwd !== b.cwd) op.cwd = l.cwd;
      if (op.pty_id !== undefined || op.cwd !== undefined) return op;
    }
    if (customTitleOf(base) !== customTitleOf(local)) {
      return { op: "rename", tab_id, title: customTitleOf(local) };
    }
    const la = activeLeafIndex(local.tree);
    if (activeLeafIndex(base.tree) !== la) {
      return { op: "activate", tab_id, leaf: la };
    }
    return null;
  }
  const fields = patchFor(base, local);
  return fields ? { op: "patch", tab_id, fields } : null;
}

/**
 * The next op that makes the store's copy of one space look like the window's,
 * or null when they already agree. One op at a time: each reply is the base
 * for the next plan, so the plan never has to predict the store's result.
 */
export function planNextOp(input: PlanInput): PlannedOp | null {
  const { spaceId, base, departed, skip } = input;
  const own = (op: TabOp): PlannedOp => ({ spaceId, op });
  const local = input.local.filter((t) => !skip.has(t.id));
  const localIds = new Set(local.map((t) => t.id));
  const baseTabs = base.tabs.filter((t) => !skip.has(t.id));

  // 1. What the window no longer shows. A tab another of this window's spaces
  // shows is being moved, and one handed to another window is that window's.
  for (const b of baseTabs) {
    if (localIds.has(b.id)) continue;
    if (input.localElsewhere.has(b.id) || departed.has(b.id)) continue;
    return own({ op: "close", tab_id: b.id });
  }

  // 2. What the store does not hold here yet: moved from another space it
  // holds, or opened.
  const baseIds = new Set(baseTabs.map((t) => t.id));
  for (let index = 0; index < local.length; index++) {
    const l = local[index];
    if (baseIds.has(l.id)) continue;
    const from = input.storeSpaceOf(l.id);
    if (from !== null && from !== spaceId) {
      return {
        spaceId: from,
        op: { op: "moveToSpace", tab_id: l.id, to_space: spaceId, index },
      };
    }
    return own({ op: "open", tab: l, activate: false });
  }

  // 3. Order, among the tabs the window shows (a departing tab may still sit
  // between them). The first one out of place takes the slot it should have.
  const shown = baseTabs.filter((t) => localIds.has(t.id));
  for (let index = 0; index < local.length; index++) {
    if (shown[index]?.id !== local[index].id) {
      const slot = base.tabs.findIndex((t) => t.id === shown[index]?.id);
      return own({
        op: "reorder",
        tab_id: local[index].id,
        index: slot < 0 ? index : slot,
      });
    }
  }

  // 4. Each tab's own state.
  for (let index = 0; index < local.length; index++) {
    const op = tabOp(shown[index], local[index]);
    if (op) return own(op);
  }

  // 5. The window's active tab.
  if (input.activeTabId !== null) {
    const index = local.findIndex((t) => t.id === input.activeTabId);
    if (
      index >= 0 &&
      base.tabs[base.activeTabIndex]?.id !== input.activeTabId
    ) {
      return own({ op: "activate", tab_id: input.activeTabId });
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Projection

export type Projected = {
  tabs: Tab[];
  /** The window's active tab, moved to the store's when the store closed it. */
  activeId: number;
  /** Leaves whose terminals the window must dispose. */
  disposeLeafIds: number[];
};

function leafNodesOf(
  node: PaneNode,
): Array<Extract<PaneNode, { kind: "leaf" }>> {
  return isLeaf(node) ? [node] : node.children.flatMap(leafNodesOf);
}

function paneShape(node: PaneNode): string {
  return isLeaf(node)
    ? "L"
    : `${node.dir}(${node.children.map(paneShape).join(",")})`;
}

/**
 * A stored tree laid onto a terminal the window shows. Same shape: the
 * window's tree with the store's sizes. Another shape: the stored tree, with
 * each leaf keeping the window's leaf (and its terminal) at the same position.
 */
function reconcileTree(
  tab: TerminalTab,
  stored: SerializedNode,
  allocId: () => number,
  dispose: number[],
): TerminalTab {
  if (paneShape(tab.paneTree) === shapeOf(stored)) {
    const sizes = splitsOf(stored);
    let i = 0;
    let changed = false;
    const walk = (n: PaneNode): PaneNode => {
      if (isLeaf(n)) return n;
      const s = sizes[i++];
      const children = n.children.map(walk);
      const want = validSplitSizes(s?.sizes, n.children.length)
        ? s.sizes
        : undefined;
      if (
        sameSizes(n.sizes, want, n.children.length) &&
        children.every((c, k) => c === n.children[k])
      ) {
        return n;
      }
      changed = true;
      return { ...n, children, sizes: want ? [...want] : undefined };
    };
    const paneTree = walk(tab.paneTree);
    return changed ? { ...tab, paneTree } : tab;
  }
  const mine = leafNodesOf(tab.paneTree);
  let at = 0;
  let activeLeafId: number | null = null;
  const walk = (n: SerializedNode): PaneNode => {
    if (n.kind === "leaf") {
      const kept = mine[at++];
      const id = kept?.id ?? allocId();
      if (n.active && activeLeafId === null) activeLeafId = id;
      return {
        ...(kept ?? {}),
        kind: "leaf",
        id,
        ...(n.cwd !== undefined && { cwd: n.cwd }),
      };
    }
    const children = n.children.map(walk);
    return {
      kind: "split",
      id: allocId(),
      dir: n.dir,
      children,
      ...(validSplitSizes(n.sizes, children.length) && { sizes: [...n.sizes] }),
    };
  };
  const paneTree = walk(stored);
  for (const extra of mine.slice(at)) dispose.push(extra.id);
  const leaves = leafNodesOf(paneTree);
  const active =
    activeLeafId ??
    (leaves.some((l) => l.id === tab.activeLeafId)
      ? tab.activeLeafId
      : leaves[0].id);
  return { ...tab, paneTree, activeLeafId: active };
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** One stored tab's change laid onto the window's copy of it. */
function reconcileTab(
  tab: Tab,
  before: StoredTab | undefined,
  after: StoredTab,
  spaceId: string,
  allocId: () => number,
  dispose: number[],
): Tab {
  let next: Tab = tab.spaceId === spaceId ? tab : ({ ...tab, spaceId } as Tab);
  if (before && sameJson(before, after)) return next;
  if (next.kind === "terminal" && after.kind === "terminal") {
    if (
      before?.kind !== "terminal" ||
      shapeOf(before.tree) !== shapeOf(after.tree) ||
      !sameJson(splitsOf(before.tree), splitsOf(after.tree))
    ) {
      next = reconcileTree(next, after.tree, allocId, dispose);
    }
    const title = customTitleOf(after) ?? undefined;
    if (
      customTitleOf(before ?? after) !== customTitleOf(after) &&
      next.customTitle !== title
    ) {
      next = { ...next, customTitle: title };
    }
    return next;
  }
  if (
    next.kind === "editor" &&
    after.kind === "markdown" &&
    before?.kind !== "markdown"
  ) {
    return {
      id: next.id,
      kind: "markdown",
      spaceId,
      title: next.title,
      path: after.path,
    };
  }
  if (
    next.kind === "markdown" &&
    after.kind === "editor" &&
    before?.kind !== "editor"
  ) {
    return {
      id: next.id,
      kind: "editor",
      spaceId,
      title: next.title,
      path: after.path,
      dirty: false,
      preview: false,
    };
  }
  if (
    "path" in after &&
    "path" in next &&
    before &&
    (before as { path?: string }).path !== after.path &&
    next.path !== after.path
  ) {
    next = { ...next, path: after.path } as Tab;
  }
  if (
    (next.kind === "editor" || next.kind === "git-diff") &&
    "preview" in next &&
    before &&
    ((before as { preview?: boolean }).preview === true) !==
      ((after as { preview?: boolean }).preview === true)
  ) {
    const preview = (after as { preview?: boolean }).preview === true;
    if (next.preview !== preview) next = { ...next, preview } as Tab;
  }
  return next;
}

/**
 * Applies what the store changed in one space, from `before` to `after`, to
 * the window's tabs. Tabs the store added are hydrated cold under the store's
 * id; tabs it dropped leave the window (their terminals are disposed unless
 * the store still holds the tab somewhere, which means it is moving); tabs it
 * changed are reconciled in place. What the window changed and has not sent
 * yet is left alone, so applying a reply to the window's own op is a no-op.
 */
export function projectStoreChange(input: {
  tabs: Tab[];
  spaceId: string;
  before: StoredState;
  after: StoredState;
  allocId: () => number;
  /** Whether the store holds a tab id in any space after the change. */
  storeHas: (tabId: number) => boolean;
  departed: ReadonlySet<number>;
  activeId: number;
}): Projected | null {
  const { tabs, spaceId, before, after, allocId, departed } = input;
  const beforeById = new Map(before.tabs.map((t) => [t.id, t]));
  const afterById = new Map(after.tabs.map((t) => [t.id, t]));
  const localById = new Map(tabs.map((t) => [t.id, t]));
  const dispose: number[] = [];
  let changed = false;

  // Dropped by the store, and still shown here in this space.
  const drop = new Set<number>();
  for (const b of before.tabs) {
    if (afterById.has(b.id)) continue;
    const mine = localById.get(b.id);
    if (!mine || mine.spaceId !== spaceId) continue;
    drop.add(b.id);
    if (!input.storeHas(b.id) && mine.kind === "terminal") {
      dispose.push(...leafNodesOf(mine.paneTree).map((l) => l.id));
    }
  }

  const out: Tab[] = [];
  for (const tab of tabs) {
    if (drop.has(tab.id)) {
      changed = true;
      continue;
    }
    const stored = afterById.get(tab.id);
    if (!stored) {
      out.push(tab);
      continue;
    }
    const next = reconcileTab(
      tab,
      beforeById.get(tab.id),
      stored,
      spaceId,
      allocId,
      dispose,
    );
    if (next !== tab) changed = true;
    out.push(next);
  }

  // Added by the store, and not shown here: a tab another view opened.
  const added: StoredTab[] = [];
  for (const a of after.tabs) {
    if (beforeById.has(a.id) || localById.has(a.id) || departed.has(a.id))
      continue;
    added.push(a);
  }
  const hydrated = hydrateTabs(added, spaceId, allocId);
  if (hydrated.length > 0) {
    changed = true;
    out.push(...hydrated);
  }

  if (!changed) return null;
  let activeId = input.activeId;
  if (!out.some((t) => t.id === activeId)) {
    // The store closed the tab the window was on: follow the store's choice
    // for the space, as a close from this window would.
    const chosen = after.tabs[after.activeTabIndex]?.id;
    const inSpace = out.filter((t) => t.spaceId === spaceId);
    activeId =
      (chosen !== undefined && out.some((t) => t.id === chosen)
        ? chosen
        : undefined) ??
      inSpace[inSpace.length - 1]?.id ??
      out[0]?.id ??
      activeId;
  }
  return { tabs: out, activeId, disposeLeafIds: dispose };
}
