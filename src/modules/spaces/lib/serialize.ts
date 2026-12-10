import {
  type AgentSessionRef,
  isLeaf,
  type PaneNode,
  type SplitDir,
  validSplitSizes,
} from "@/modules/terminal/lib/panes";
import type {
  EditorTab,
  GitCommitFileDiffTab,
  GitDiffTab,
  GitHistoryTab,
  MarkdownTab,
  PreviewTab,
  Tab,
  TerminalTab,
} from "@/modules/tabs/lib/useTabs";

export type SerializedNode =
  | {
      kind: "leaf";
      cwd?: string;
      active?: boolean;
      /**
       * The shell this leaf shows. A leaf of this run views that shell
       * again; a leaf of an earlier run spawns a new one.
       */
      ptyId?: number;
      ptyInstance?: string;
      /**
       * The agent conversation this pane ran. Written by the process when a
       * hook reports it; a leaf whose shell is gone resumes it at boot.
       */
      session?: AgentSessionRef;
    }
  | {
      kind: "split";
      dir: SplitDir;
      children: SerializedNode[];
      /** Percent per child after a resize; absent means even. */
      sizes?: number[];
    };

/**
 * `id` is the process-wide tab id. `local` marks a tab whose content stays in
 * its window (a private shell, a dirty buffer, an AI or git diff): the store
 * lists it for the monitor and never writes it to disk.
 */
export type SerializedTab = { local?: boolean } & (
  | {
      kind: "terminal";
      tree: SerializedNode;
      blocks?: boolean;
      customTitle?: string;
      /** The tab's own shell; absent follows the setting. */
      shell?: string;
      id?: number;
    }
  | { kind: "editor"; path: string; preview?: boolean; id?: number }
  | { kind: "preview"; url: string; id?: number }
  | { kind: "markdown"; path: string; id?: number }
  | { kind: "ai-diff"; title: string; path: string; id?: number }
  // Git views are only ever `local` in the store: a restart has no reason to
  // reopen a stale diff, so they stay in their window when a space moves.
  | {
      kind: "git-diff";
      title: string;
      path: string;
      repoRoot: string;
      mode: GitDiffTab["mode"];
      originalPath: string | null;
      preview: boolean;
      id?: number;
    }
  | { kind: "git-history"; title: string; repoRoot: string; id?: number }
  | {
      kind: "git-commit-file";
      title: string;
      repoRoot: string;
      sha: string;
      shortSha: string;
      subject: string;
      path: string;
      originalPath: string | null;
      id?: number;
    }
);

function basename(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : path;
}

function titleFromUrl(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url || "preview";
  }
}

type LeafPty = {
  ptyIdForLeaf: (leafId: number) => number | null;
  ptyInstance: string;
};

function serializeNode(
  node: PaneNode,
  activeLeafId: number,
  pty?: LeafPty,
): SerializedNode {
  if (isLeaf(node)) {
    // The shell the leaf shows, so another window (or this one, reloaded)
    // can view it. A leaf hydrated to view a shell names it in its
    // `ptyAttachment` until its terminal mounts.
    const ptyId = pty
      ? (pty.ptyIdForLeaf(node.id) ?? node.ptyAttachment?.ptyId ?? null)
      : null;
    return {
      kind: "leaf",
      ...(node.cwd !== undefined && { cwd: node.cwd }),
      ...(node.id === activeLeafId && { active: true }),
      ...(pty && ptyId !== null && { ptyId, ptyInstance: pty.ptyInstance }),
    };
  }
  return {
    kind: "split",
    dir: node.dir,
    children: node.children.map((c) => serializeNode(c, activeLeafId, pty)),
    ...(validSplitSizes(node.sizes, node.children.length) && {
      sizes: node.sizes,
    }),
  };
}

export function isSerializableTab(tab: Tab): boolean {
  switch (tab.kind) {
    case "terminal":
      return !tab.private;
    case "editor":
    case "preview":
    case "markdown":
      return true;
    default:
      return false;
  }
}

/**
 * Whether a tab can be shown by another window: the store carries it (it is
 * not `local`). A move changes only the space's view, so what the store does
 * not hold stays in this window.
 */
export function isMovableToWindow(tab: Tab): boolean {
  return serializeTabForStore(tab).local !== true;
}

function serializeGitTab(
  tab: GitDiffTab | GitHistoryTab | GitCommitFileDiffTab,
): SerializedTab {
  switch (tab.kind) {
    case "git-diff":
      return {
        kind: "git-diff",
        title: tab.title,
        path: tab.path,
        repoRoot: tab.repoRoot,
        mode: tab.mode,
        originalPath: tab.originalPath,
        preview: tab.preview,
      };
    case "git-history":
      return { kind: "git-history", title: tab.title, repoRoot: tab.repoRoot };
    case "git-commit-file":
      return {
        kind: "git-commit-file",
        title: tab.title,
        repoRoot: tab.repoRoot,
        sha: tab.sha,
        shortSha: tab.shortSha,
        subject: tab.subject,
        path: tab.path,
        originalPath: tab.originalPath,
      };
  }
}

/**
 * A tab as the store holds it. Every tab is listed; the ones whose content
 * cannot leave the window are `local`, and a private shell names no PTY.
 */
export function serializeTabForStore(tab: Tab, pty?: LeafPty): SerializedTab {
  switch (tab.kind) {
    case "terminal":
      return tab.private
        ? {
            kind: "terminal",
            tree: serializeNode(tab.paneTree, tab.activeLeafId),
            id: tab.id,
            local: true,
          }
        : (serializeTab(tab, pty) as SerializedTab);
    case "editor":
      return {
        kind: "editor",
        path: tab.path,
        ...(tab.preview && { preview: true }),
        id: tab.id,
        ...(tab.dirty && { local: true }),
      };
    case "ai-diff":
      return {
        kind: "ai-diff",
        title: tab.title,
        path: tab.path,
        id: tab.id,
        local: true,
      };
    case "git-diff":
    case "git-history":
    case "git-commit-file":
      return { ...serializeGitTab(tab), id: tab.id, local: true };
    default:
      return serializeTab(tab, pty) as SerializedTab;
  }
}

function serializeTab(tab: Tab, pty?: LeafPty): SerializedTab | null {
  if (!isSerializableTab(tab)) return null;
  // Tab ids are process-wide: every window keeps the id the store and the
  // monitor already know.
  const id = { id: tab.id };
  switch (tab.kind) {
    case "terminal":
      return {
        kind: "terminal",
        tree: serializeNode(tab.paneTree, tab.activeLeafId, pty),
        ...(tab.blocks && { blocks: true }),
        ...(tab.customTitle !== undefined && { customTitle: tab.customTitle }),
        ...(tab.shell && { shell: tab.shell }),
        ...id,
      };
    case "editor":
      return { kind: "editor", path: tab.path, ...id };
    case "preview":
      return { kind: "preview", url: tab.url, ...id };
    case "markdown":
      return { kind: "markdown", path: tab.path, ...id };
    default:
      return null;
  }
}

/** Tabs as the spaces store holds them (see {@link serializeTabForStore}). */
export function serializeTabsForStore(
  tabs: Tab[],
  opts: {
    ptyIdForLeaf?: (leafId: number) => number | null;
    ptyInstance?: string;
  } = {},
): SerializedTab[] {
  const pty =
    opts.ptyIdForLeaf && opts.ptyInstance
      ? { ptyIdForLeaf: opts.ptyIdForLeaf, ptyInstance: opts.ptyInstance }
      : undefined;
  return tabs.map((tab) => serializeTabForStore(tab, pty));
}

type HydratedTree = {
  tree: PaneNode;
  activeLeafId: number;
  firstLeafCwd?: string;
  hasPtyAttachment: boolean;
};

/**
 * This process run's PTY instance. A stored leaf whose shell belongs to it is
 * still running: hydrating it views that shell (`pty_view`) instead of
 * spawning one. Unset (tests, before boot), every leaf spawns fresh.
 */
let livePtyInstance: string | null = null;

export function setLivePtyInstance(instance: string | null): void {
  livePtyInstance = instance;
}

function hydrateNode(
  node: SerializedNode,
  allocId: () => number,
  acc: { activeLeafId: number | null },
): PaneNode {
  if (node.kind === "leaf") {
    // A shell of an earlier run is gone, so that leaf spawns a fresh one; a
    // shell of this run is viewed.
    const id = allocId();
    if (node.active && acc.activeLeafId === null) acc.activeLeafId = id;
    const viewed =
      livePtyInstance !== null &&
      typeof node.ptyId === "number" &&
      node.ptyInstance === livePtyInstance
        ? { ptyId: node.ptyId, checkpoint: "0", cols: 0, rows: 0 }
        : undefined;
    const attachment = viewed;
    return {
      kind: "leaf",
      id,
      ...(node.cwd !== undefined && { cwd: node.cwd }),
      // A shell of this run is viewed; anything else resumes its conversation.
      ...(!attachment && node.session !== undefined && { resume: node.session }),
      ...(attachment && { ptyAttachment: attachment }),
    };
  }
  const children = node.children.map((c) => hydrateNode(c, allocId, acc));
  if (children.length === 0) return { kind: "leaf", id: allocId() };
  if (children.length === 1) return children[0];
  return {
    kind: "split",
    id: allocId(),
    dir: node.dir,
    children,
    ...(validSplitSizes(node.sizes, children.length) && {
      sizes: [...node.sizes],
    }),
  };
}

function hydrateTree(
  tree: SerializedNode,
  allocId: () => number,
): HydratedTree {
  const acc: { activeLeafId: number | null } = { activeLeafId: null };
  const paneTree = hydrateNode(tree, allocId, acc);
  const leaves = collectLeaves(paneTree);
  const activeLeafId = acc.activeLeafId ?? leaves[0]?.id ?? allocId();
  const firstLeafCwd =
    leaves.find((l) => l.id === activeLeafId)?.cwd ?? leaves[0]?.cwd;
  return {
    tree: paneTree,
    activeLeafId,
    firstLeafCwd,
    hasPtyAttachment: leaves.some((l) => l.ptyAttachment !== undefined),
  };
}

function collectLeaves(node: PaneNode): Array<Extract<PaneNode, { kind: "leaf" }>> {
  if (isLeaf(node)) return [node];
  return node.children.flatMap(collectLeaves);
}

function hydrateTab(
  s: SerializedTab,
  spaceId: string,
  allocId: () => number,
): Tab | null {
  // A `local` tab's content died with the window that had it.
  if (s.local) return null;
  // The stored id is process-wide (the store renumbers older ones at load),
  // so the tab keeps it; leaf and split ids are always this window's own.
  const tabId = (): number =>
    typeof s.id === "number" && Number.isInteger(s.id) && s.id > 0
      ? s.id
      : allocId();
  switch (s.kind) {
    case "terminal": {
      const { tree, activeLeafId, firstLeafCwd, hasPtyAttachment } =
        hydrateTree(s.tree, allocId);
      const title =
        s.customTitle ??
        (firstLeafCwd ? basename(firstLeafCwd) : s.blocks ? "blocks" : "shell");
      return {
        id: tabId(),
        kind: "terminal",
        spaceId,
        cold: !hasPtyAttachment,
        title,
        cwd: firstLeafCwd,
        paneTree: tree,
        activeLeafId,
        ...(s.blocks && { blocks: true }),
        ...(s.customTitle !== undefined && { customTitle: s.customTitle }),
        ...(typeof s.shell === "string" && s.shell && { shell: s.shell }),
      } satisfies TerminalTab;
    }
    case "editor":
      return {
        id: tabId(),
        kind: "editor",
        spaceId,
        cold: true,
        title: basename(s.path),
        path: s.path,
        dirty: false,
        preview: s.preview === true,
      } satisfies EditorTab;
    case "preview":
      return {
        id: tabId(),
        kind: "preview",
        spaceId,
        cold: true,
        title: titleFromUrl(s.url),
        url: s.url,
      } satisfies PreviewTab;
    case "markdown":
      return {
        id: tabId(),
        kind: "markdown",
        spaceId,
        cold: true,
        title: basename(s.path),
        path: s.path,
      } satisfies MarkdownTab;
    case "git-diff":
      return {
        id: tabId(),
        kind: "git-diff",
        spaceId,
        title: s.title,
        path: s.path,
        repoRoot: s.repoRoot,
        mode: s.mode,
        originalPath: s.originalPath,
        preview: s.preview,
      } satisfies GitDiffTab;
    case "git-history":
      return {
        id: tabId(),
        kind: "git-history",
        spaceId,
        title: s.title,
        repoRoot: s.repoRoot,
      } satisfies GitHistoryTab;
    case "git-commit-file":
      return {
        id: tabId(),
        kind: "git-commit-file",
        spaceId,
        title: s.title,
        repoRoot: s.repoRoot,
        sha: s.sha,
        shortSha: s.shortSha,
        subject: s.subject,
        path: s.path,
        originalPath: s.originalPath,
      } satisfies GitCommitFileDiffTab;
    default:
      return null;
  }
}

export function freshTerminalTab(
  spaceId: string,
  cwd: string | null,
  allocId: () => number,
): TerminalTab {
  const leafId = allocId();
  return {
    id: allocId(),
    kind: "terminal",
    spaceId,
    cold: true,
    title: cwd ? basename(cwd) : "shell",
    cwd: cwd ?? undefined,
    paneTree: { kind: "leaf", id: leafId, ...(cwd && { cwd }) },
    activeLeafId: leafId,
  };
}

export function hydrateTabs(
  serialized: SerializedTab[],
  spaceId: string,
  allocId: () => number,
): Tab[] {
  if (!Array.isArray(serialized)) return [];
  const out: Tab[] = [];
  for (const s of serialized) {
    try {
      const tab = hydrateTab(s, spaceId, allocId);
      if (tab) out.push(tab);
    } catch {
      // Skip corrupted entries rather than failing the whole restore.
    }
  }
  return out;
}
