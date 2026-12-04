import {
  isLeaf,
  type PaneNode,
  type SplitDir,
  validSplitSizes,
} from "@/modules/terminal/lib/panes";
import type {
  PtyAttachmentRef,
  PtyHandoffCheckpoint,
} from "@/modules/terminal/lib/ptyHandoff";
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
      ptyAttachment?: PtyAttachmentRef;
      /**
       * The shell this leaf had when the layout was saved. Persistence only:
       * a restore ignores both, and a handoff carries `leafPtyIds` instead.
       */
      ptyId?: number;
      ptyInstance?: string;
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
  // reopen a stale diff. They also travel in a live cross-window handoff.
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
    // A live leaf's `ptyAttachment` is a leftover from the handoff that
    // created it. It is never written out: on disk it would point a restored
    // leaf at a dead PTY, and in a later handoff it would let a cold leaf claim
    // a PTY it no longer owns. `stampHandoffAttachments` sets it fresh. The
    // persisted `ptyId` is different: it says which shell to *rescue* when the
    // page that owned it goes away, and the restore still spawns a fresh one.
    // A leaf adopted in a handoff owns its PTY before its terminal mounts, so
    // until the session starts only the attachment names the shell. Ids are
    // never reused within a process, and a rescue only claims frozen ids, so
    // an attachment whose shell has since exited claims nothing.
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
 * Whether a cross-window handoff can carry this tab without losing anything.
 * Broader than {@link isSerializableTab} (git views travel too) but stricter
 * for editors: a dirty buffer only serializes its path, so it stays behind.
 */
export function isHandoffMovable(tab: Tab): boolean {
  switch (tab.kind) {
    case "git-diff":
    case "git-history":
    case "git-commit-file":
      return true;
    case "editor":
      return !tab.dirty;
    default:
      return isSerializableTab(tab);
  }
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
        : (serializeTab(tab, false, pty) as SerializedTab);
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
      return serializeTab(tab, false, pty) as SerializedTab;
  }
}

function serializeTab(
  tab: Tab,
  forHandoff: boolean,
  pty?: LeafPty,
): SerializedTab | null {
  if (forHandoff) {
    if (!isHandoffMovable(tab)) return null;
    if (
      tab.kind === "git-diff" ||
      tab.kind === "git-history" ||
      tab.kind === "git-commit-file"
    ) {
      return { ...serializeGitTab(tab), id: tab.id };
    }
  } else if (!isSerializableTab(tab)) {
    return null;
  }
  // Tab ids are process-wide, so a handoff carries them too: the receiving
  // window keeps the id the store and the monitor already know.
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

/**
 * Tabs as carried by a cross-window handoff: only {@link isHandoffMovable}
 * tabs, in order, so leaf order matches `detachTabsForHandoff`.
 */
export function serializeTabsForHandoff(tabs: Tab[]): SerializedTab[] {
  // Never the persisted PTY ids: a handoff carries `leafPtyIds` separately,
  // and a stale id here would make `stampHandoffAttachments` attach the wrong
  // shell.
  return serializeTabList(tabs, true);
}

function serializeTabList(
  tabs: Tab[],
  forHandoff: boolean,
  pty?: LeafPty,
): SerializedTab[] {
  const out: SerializedTab[] = [];
  for (const tab of tabs) {
    const s = serializeTab(tab, forHandoff, pty);
    if (s) out.push(s);
  }
  return out;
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
  keepPty: boolean,
): PaneNode {
  if (node.kind === "leaf") {
    // A shell of an earlier run is gone, so that leaf spawns a fresh one; a
    // shell of this run is viewed. `ptyAttachment` stamped by a live handoff
    // is kept only with `keepPty`.
    const id = allocId();
    if (node.active && acc.activeLeafId === null) acc.activeLeafId = id;
    const viewed =
      livePtyInstance !== null &&
      typeof node.ptyId === "number" &&
      node.ptyInstance === livePtyInstance
        ? { ptyId: node.ptyId, checkpoint: "0", cols: 0, rows: 0 }
        : undefined;
    const attachment = (keepPty && node.ptyAttachment) || viewed;
    return {
      kind: "leaf",
      id,
      ...(node.cwd !== undefined && { cwd: node.cwd }),
      ...(attachment && { ptyAttachment: attachment }),
    };
  }
  const children = node.children.map((c) =>
    hydrateNode(c, allocId, acc, keepPty),
  );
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
  keepPty: boolean,
): HydratedTree {
  const acc: { activeLeafId: number | null } = { activeLeafId: null };
  const paneTree = hydrateNode(tree, allocId, acc, keepPty);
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
  keepPty: boolean,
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
        hydrateTree(s.tree, allocId, keepPty);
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

function stampNode(
  node: SerializedNode,
  next: () => PtyAttachmentRef | null,
): SerializedNode {
  if (node.kind === "leaf") {
    const attachment = next();
    const { ptyAttachment: _stale, ...rest } = node;
    return attachment ? { ...rest, ptyAttachment: attachment } : rest;
  }
  return {
    ...node,
    children: node.children.map((child) => stampNode(child, next)),
  };
}

/**
 * Attach prepared handoff checkpoints to serialized terminal leaves.
 *
 * `leafPtyIds` is the leaf-order PTY id list returned by
 * `detachTabsForHandoff`; each entry names the PTY the leaf owned before the
 * move, so cold leaves stay cold instead of inheriting a neighbour's
 * checkpoint. Without it, checkpoints are assigned in request order.
 */
export function stampHandoffAttachments(
  serialized: SerializedTab[],
  checkpoints: PtyHandoffCheckpoint[],
  leafPtyIds?: Array<number | null>,
): SerializedTab[] {
  const byPty = new Map(checkpoints.map((c) => [c.ptyId, c]));
  const ordered = leafPtyIds
    ? leafPtyIds.map((ptyId) => (ptyId === null ? null : byPty.get(ptyId)))
    : checkpoints;
  let index = 0;
  const next = (): PtyAttachmentRef | null => {
    const checkpoint = ordered[index++];
    if (!checkpoint) return null;
    return {
      ptyId: checkpoint.ptyId,
      checkpoint: checkpoint.checkpoint,
      cols: checkpoint.cols,
      rows: checkpoint.rows,
    };
  };
  return serialized.map((tab) =>
    tab.kind === "terminal" ? { ...tab, tree: stampNode(tab.tree, next) } : tab,
  );
}

export function hydrateTabs(
  serialized: SerializedTab[],
  spaceId: string,
  allocId: () => number,
  opts: { keepPty?: boolean } = {},
): Tab[] {
  if (!Array.isArray(serialized)) return [];
  const out: Tab[] = [];
  for (const s of serialized) {
    try {
      const tab = hydrateTab(s, spaceId, allocId, opts.keepPty === true);
      if (tab) out.push(tab);
    } catch {
      // Skip corrupted entries rather than failing the whole restore.
    }
  }
  return out;
}
