import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  FileAddIcon,
  Folder01Icon,
  FolderAddIcon,
  Refresh01Icon,
  Search01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { IS_MAC } from "@/lib/platform";
import { isRemoteRuntime } from "@/lib/remoteRuntime";
import { cn } from "@/lib/utils";
import { currentWorkspaceEnv } from "@/modules/workspace";
import { downloadPaths } from "@/modules/web-remote/transfers/download";
import { toast } from "sonner";
import { ExplorerSearch, type ExplorerSearchHandle } from "./ExplorerSearch";
import {
  EntryRow,
  PendingRow,
  StatusRow,
  type RowActions,
  type SelectModifiers,
} from "./TreeRow";
import { InlineInput } from "./InlineInput";
import {
  copyToClipboard,
  relativePath,
  revealInFinder,
} from "./lib/contextActions";
import { FileIcon, FolderIcon } from "./FileIcon";
import {
  isPasteShortcut,
  pasteClipboardFiles,
  pasteTargetDir,
  parentDir as parentOf,
} from "./lib/clipboardPaste";
import { extractZip, isZipPath } from "./lib/extractZip";
import { useWorkspaceEnvStore } from "@/modules/workspace";
import { isLiveServerPage } from "@/modules/live-server/liveServer";
import { COMPACT_CONTENT, COMPACT_ITEM } from "./lib/menuItemClass";
import { dropTargetDir as folderUnderPointer } from "./lib/dropTarget";
import {
  downloadMenuItem,
  showsUploadItems,
} from "./lib/transferMenu";
import { focusedFolder, useExplorerFolder } from "./lib/explorerFolder";
import { useExplorerDnd } from "./lib/useExplorerDnd";
import { useExplorerFileDrop } from "./lib/useExplorerFileDrop";
import { collectDropEntries } from "@/modules/web-remote/transfers/dropEntries";
import {
  planFromEntries,
  planFromFiles,
  type UploadPlan,
} from "@/modules/web-remote/transfers/uploadPlan";
import { runUpload } from "@/modules/web-remote/transfers/upload";
import {
  TransferToast,
  type TransferStatus,
} from "@/modules/web-remote/transfers/TransferToast";
import { useFileTree } from "./lib/useFileTree";
import { useGitStatus } from "./lib/useGitStatus";
import type { GitStatusCode } from "./lib/gitStatusUtils";
import { useGlobalShortcuts } from "@/modules/shortcuts";
import { usePreferencesStore } from "@/modules/settings/preferences";
import type { GitStatusSnapshot } from "@/modules/git";
import type { TerminalPathDropTarget } from "@/modules/terminal";

export type FileExplorerHandle = {
  focus: () => void;
  isFocused: () => boolean;
  focusSearch: () => void;
};

type Props = {
  rootPath: string | null;
  activeFilePath?: string | null;
  onOpenFile: (path: string, pin?: boolean) => void;
  /** Open a file on the right of a split view, beside the active tab. */
  onOpenFileToSide?: (path: string) => void;
  onOpenFolder?: () => void;
  onPathRenamed?: (from: string, to: string) => void;
  onPathsDeleted?: (paths: string[]) => void;
  canReplacePath?: (path: string) => boolean;
  onRevealInTerminal?: (path: string) => void;
  onOpenInSourceControl?: (path: string) => void;
  onOpenGitHistory?: (path: string) => void;
  /** Serves a folder, or an HTML file's folder, with the Live Server. */
  onServeLive?: (path: string) => void;
  onAttachToAgent?: (path: string) => void;
  pathDropTarget?: TerminalPathDropTarget;
  gitStatus?: GitStatusSnapshot | null;
  /**
   * The explorer is on screen (default true). It stays mounted when the sidebar
   * collapses to keep its tree and selection, but while hidden it holds no fs
   * watchers or drop listener and does no reloads; showing it resyncs once.
   */
  visible?: boolean;
};

type Row =
  | {
      kind: "entry";
      key: string;
      path: string;
      name: string;
      isDir: boolean;
      isExpanded: boolean;
      depth: number;
      gitignored: boolean;
      gitStatusCode: GitStatusCode | null;
    }
  | {
      kind: "rename";
      key: string;
      path: string;
      name: string;
      isDir: boolean;
      depth: number;
      gitignored: boolean;
      gitStatusCode: GitStatusCode | null;
    }
  | { kind: "pending"; key: string; depth: number; pendingKind: "file" | "dir" }
  | {
      kind: "status";
      key: string;
      depth: number;
      tone: "muted" | "error";
      message: string;
    };

const ROW_HEIGHT = 24;
const PASTE_HINT = IS_MAC ? "⌘V" : "Ctrl+V";
const RENAME_KEY = "F2";
const OVERSCAN = 8;

function basename(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : path;
}

function buildRows(
  rootPath: string,
  tree: ReturnType<typeof useFileTree>,
  lookup: (path: string) => GitStatusCode | null,
): { rows: Row[]; entryIndexByPath: Map<string, number> } {
  const rows: Row[] = [];
  const entryIndexByPath = new Map<string, number>();

  const walk = (parent: string, depth: number, parentIgnored: boolean) => {
    const node = tree.nodes[parent];
    if (!node || node.status !== "loaded") return;
    for (const entry of node.entries) {
      const path = tree.joinPath(parent, entry.name);
      const isDir = entry.kind === "dir";
      const expanded = isDir && tree.expanded.has(path);
      const isRenaming = tree.renaming === path;
      const gitignored = parentIgnored || entry.gitignored;
      const gitStatusCode = gitignored ? null : lookup(path);
      if (isRenaming) {
        rows.push({
          kind: "rename",
          key: `rename:${path}`,
          path,
          name: entry.name,
          isDir,
          depth,
          gitignored,
          gitStatusCode,
        });
      } else {
        entryIndexByPath.set(path, rows.length);
        rows.push({
          kind: "entry",
          key: path,
          path,
          name: entry.name,
          isDir,
          isExpanded: expanded,
          depth,
          gitignored,
          gitStatusCode,
        });
      }
      if (isDir && expanded) {
        const child = tree.nodes[path];
        if (tree.pendingCreate?.parentPath === path) {
          rows.push({
            kind: "pending",
            key: `pending:${path}`,
            depth: depth + 1,
            pendingKind: tree.pendingCreate.kind,
          });
        }
        if (child?.status === "loading") {
          rows.push({
            kind: "status",
            key: `loading:${path}`,
            depth: depth + 1,
            tone: "muted",
            message: "Loading…",
          });
        } else if (child?.status === "error") {
          rows.push({
            kind: "status",
            key: `error:${path}`,
            depth: depth + 1,
            tone: "error",
            message: child.message,
          });
        } else if (child?.status === "loaded") {
          walk(path, depth + 1, gitignored);
        }
      }
    }
  };

  walk(rootPath, 0, false);
  return { rows, entryIndexByPath };
}

export const FileExplorer = memo(
  forwardRef<FileExplorerHandle, Props>(function FileExplorer(
    {
      rootPath,
      activeFilePath,
      onOpenFile,
      onOpenFileToSide,
      onOpenFolder,
      onPathRenamed,
      onPathsDeleted,
      canReplacePath,
      onRevealInTerminal,
      onOpenInSourceControl,
      onOpenGitHistory,
      onServeLive,
      onAttachToAgent,
      pathDropTarget,
      gitStatus,
      visible = true,
    },
    ref,
  ) {
    const tree = useFileTree(rootPath, {
      onPathRenamed,
      onPathsDeleted,
      canReplacePath,
      active: visible,
    });
    const gitDecorations = usePreferencesStore((s) => s.explorerGitDecorations);
    const { lookup: lookupGitStatus } = useGitStatus(
      rootPath,
      gitDecorations ? gitStatus : null,
      gitDecorations,
    );
    const [selectedPaths, setSelectedPaths] = useState<Set<string>>(
      () => new Set(),
    );
    const [anchorPath, setAnchorPath] = useState<string | null>(null);
    const workspace = useWorkspaceEnvStore((s) => s.env);
    const pasteBusyRef = useRef(false);
    const pasteScopeRef = useRef({ rootPath, workspace });
    const [pastedSelection, setPastedSelection] = useState<{
      scope: typeof pasteScopeRef.current;
      paths: string[];
    } | null>(null);
    useLayoutEffect(() => {
      pasteScopeRef.current = { rootPath, workspace };
      return () => {
        pasteScopeRef.current = { rootPath: null, workspace };
      };
    }, [rootPath, workspace]);
    const selectedPathsRef = useRef(selectedPaths);
    useLayoutEffect(() => {
      selectedPathsRef.current = selectedPaths;
    }, [selectedPaths]);
    const anchorPathRef = useRef(anchorPath);
    useLayoutEffect(() => {
      anchorPathRef.current = anchorPath;
    }, [anchorPath]);
    const [isSearchOpen, setIsSearchOpen] = useState(false);
    const [isSearchActive, setIsSearchActive] = useState(false);
    const searchRef = useRef<ExplorerSearchHandle>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const scrollRef = useRef<HTMLDivElement>(null);

    const { rows, entryIndexByPath } = useMemo(() => {
      if (!rootPath)
        return {
          rows: [] as Row[],
          entryIndexByPath: new Map<string, number>(),
        };
      return buildRows(rootPath, tree, lookupGitStatus);
      // `tree` is intentionally omitted: its identity changes every render, but
      // the listed fields are the only inputs buildRows actually reads.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [
      rootPath,
      tree.nodes,
      tree.expanded,
      tree.renaming,
      tree.pendingCreate,
      lookupGitStatus,
    ]);

    // The status bar's storage figures follow the folder the explorer is on.
    const setExplorerFolder = useExplorerFolder((s) => s.setFolder);
    useEffect(() => {
      setExplorerFolder(
        focusedFolder(rootPath, selectedPaths, (path) => {
          const index = entryIndexByPath.get(path);
          const row = index === undefined ? undefined : rows[index];
          return row?.kind === "entry" && row.isDir;
        }),
      );
    }, [rootPath, selectedPaths, rows, entryIndexByPath, setExplorerFolder]);

    const rowActions = useMemo<RowActions>(
      () => ({
        toggle: tree.toggle,
        beginRename: tree.beginRename,
        commitRename: tree.commitRename,
        cancelRename: tree.cancelRename,
      }),
      [tree.toggle, tree.beginRename, tree.commitRename, tree.cancelRename],
    );
    const renameInProgress =
      tree.renaming !== null || tree.pendingCreate !== null;

    const [menuTarget, setMenuTarget] = useState<{
      path: string;
      name: string;
      isDir: boolean;
    } | null>(null);
    const [deleteConfirm, setDeleteConfirm] = useState(false);
    const [menuIsBatch, setMenuIsBatch] = useState(false);
    // Bumped on every right-click so the menu content remounts and the popper
    // re-anchors to the new cursor (floating-ui won't reposition on an anchor
    // change alone, only on scroll/resize).
    const [menuNonce, setMenuNonce] = useState(0);

    // One browser transfer at a time: its bytes, where it is, and how to stop
    // it. The host deletes the staging data on the abort request.
    const [transfer, setTransfer] = useState<{
      name: string;
      done: number;
      total: number;
      startedAt: number;
      status: TransferStatus;
      message?: string;
    } | null>(null);
    const [transferNow, setTransferNow] = useState(() => Date.now());
    const transferAbortRef = useRef<AbortController | null>(null);
    const filesInputRef = useRef<HTMLInputElement>(null);
    const folderInputRef = useRef<HTMLInputElement>(null);
    const pickDestRef = useRef<string | null>(null);
    const [webDropTarget, setWebDropTarget] = useState<string | null>(null);
    const transferRunning =
      transfer?.status === "uploading" || transfer?.status === "copying";
    useEffect(() => {
      if (!transferRunning) return;
      const id = window.setInterval(() => setTransferNow(Date.now()), 500);
      return () => window.clearInterval(id);
    }, [transferRunning]);
    // A reload would abandon an upload; the host's sweeper cleans it up, but
    // the page should say so first.
    useEffect(() => {
      if (!transferRunning) return;
      const guard = (event: BeforeUnloadEvent) => {
        event.preventDefault();
        event.returnValue = "";
      };
      window.addEventListener("beforeunload", guard);
      return () => window.removeEventListener("beforeunload", guard);
    }, [transferRunning]);
    // React has no `webkitdirectory` prop; the folder picker needs the
    // attribute itself.
    useEffect(() => {
      folderInputRef.current?.setAttribute("webkitdirectory", "");
    }, []);

    const entryPaths = useMemo<string[]>(() => {
      const out: string[] = [];
      for (const row of rows) if (row.kind === "entry") out.push(row.path);
      return out;
    }, [rows]);
    const entryPathsRef = useRef(entryPaths);
    useLayoutEffect(() => {
      entryPathsRef.current = entryPaths;
    }, [entryPaths]);

    const collapseSelectionTo = useCallback((path: string) => {
      setSelectedPaths(new Set([path]));
      setAnchorPath(path);
    }, []);

    const getSelectedPaths = useCallback(() => selectedPathsRef.current, []);

    // Stable identity (reads fresh state off refs) so the memoized EntryRow
    // doesn't re-render on every selection change.
    const handleEntrySelect = useCallback(
      (path: string, modifiers: SelectModifiers) => {
        if (modifiers.shift) {
          const paths = entryPathsRef.current;
          const anchor = anchorPathRef.current ?? path;
          const anchorIdx = paths.indexOf(anchor);
          const idx = paths.indexOf(path);
          if (anchorIdx === -1 || idx === -1) {
            collapseSelectionTo(path);
            return;
          }
          const [lo, hi] =
            anchorIdx <= idx ? [anchorIdx, idx] : [idx, anchorIdx];
          setSelectedPaths(new Set(paths.slice(lo, hi + 1)));
          if (anchorPathRef.current === null) setAnchorPath(anchor);
          return;
        }
        if (modifiers.mod) {
          setSelectedPaths((curr) => {
            const next = new Set(curr);
            if (next.has(path)) next.delete(path);
            else next.add(path);
            return next;
          });
          setAnchorPath(path);
          return;
        }
        collapseSelectionTo(path);
      },
      [collapseSelectionTo],
    );

    const isDirAt = useCallback(
      (path: string): boolean | undefined => {
        const idx = entryIndexByPath.get(path);
        const row = idx !== undefined ? rows[idx] : undefined;
        return row?.kind === "entry" ? row.isDir : undefined;
      },
      [entryIndexByPath, rows],
    );
    const dnd = useExplorerDnd({
      rootPath: rootPath ?? "",
      isDir: isDirAt,
      onMove: tree.movePaths,
      getSelectedPaths,
      collapseSelectionTo,
      pathDropTarget,
    });

    const fileDrop = useExplorerFileDrop({
      rootPath,
      enabled: visible,
      isDir: isDirAt,
      onCopied: tree.refresh,
    });

    const startUpload = useCallback(
      async (plan: UploadPlan, destDir: string) => {
        if (transferAbortRef.current) return;
        const controller = new AbortController();
        transferAbortRef.current = controller;
        const firstName = plan.files[0]?.path.split("/").pop();
        const name =
          plan.files.length === 1
            ? firstName || plan.files[0].path
            : plan.files.length > 1
              ? `${plan.files.length} files`
              : plan.dirs[0]?.split("/").pop() || "folder";
        const total = plan.files.reduce((sum, file) => sum + file.size, 0);
        const startedAt = Date.now();
        setTransferNow(startedAt);
        setTransfer({ name, done: 0, total, startedAt, status: "uploading" });
        try {
          await runUpload(plan, destDir, {
            workspace,
            signal: controller.signal,
            onProgress: ({ done, total }) =>
              setTransfer((current) =>
                current ? { ...current, done, total } : current,
              ),
          });
          setTransfer((current) =>
            current
              ? {
                  ...current,
                  done: total,
                  status: "done",
                  message: `In ${destDir}`,
                }
              : current,
          );
          tree.refresh(destDir);
        } catch (error) {
          const aborted = (error as { name?: string }).name === "AbortError";
          setTransfer((current) =>
            current
              ? {
                  ...current,
                  status: aborted ? "cancelled" : "error",
                  message: aborted
                    ? "Nothing was written to the folder."
                    : String((error as Error)?.message ?? error),
                }
              : current,
          );
        } finally {
          transferAbortRef.current = null;
        }
      },
      [tree.refresh, workspace],
    );

    const pickUpload = useCallback(
      (destDir: string, kind: "files" | "folder") => {
        pickDestRef.current = destDir;
        (kind === "folder" ? folderInputRef.current : filesInputRef.current)?.click();
      },
      [],
    );

    const onPicked = useCallback(
      (input: HTMLInputElement | null) => {
        const destDir = pickDestRef.current;
        pickDestRef.current = null;
        const files = input ? Array.from(input.files ?? []) : [];
        if (input) input.value = "";
        if (!destDir || files.length === 0) return;
        void startUpload(planFromFiles(files), destDir);
      },
      [startUpload],
    );

    const dropTargetDir =
      dnd.dropTargetDir ?? fileDrop.externalTargetDir ?? webDropTarget;
    const rootIsDropTarget =
      dropTargetDir != null && dropTargetDir === rootPath;
    useEffect(() => {
      if (!dropTargetDir || dropTargetDir === rootPath) return;
      if (tree.expanded.has(dropTargetDir)) return;
      const id = window.setTimeout(() => tree.expand(dropTargetDir), 700);
      return () => window.clearTimeout(id);
    }, [dropTargetDir, rootPath, tree.expanded, tree.expand]);

    const pasteInto = useCallback(
      async (destDir: string, sources?: string[]) => {
        if (!rootPath || pasteBusyRef.current) return;
        pasteBusyRef.current = true;
        const scope = pasteScopeRef.current;
        const isCurrent = () => pasteScopeRef.current === scope;
        try {
          const paths = await pasteClipboardFiles(
            destDir,
            {
              root: rootPath,
              workspace,
              isCurrent,
              refresh: (path) => tree.refresh(path, true),
            },
            sources,
          );
          if (isCurrent() && paths.length > 0)
            setPastedSelection({ scope, paths });
        } finally {
          pasteBusyRef.current = false;
        }
      },
      [rootPath, workspace, tree.refresh],
    );

    const extractHere = useCallback(
      async (archive: string) => {
        if (!rootPath) return;
        const scope = pasteScopeRef.current;
        const folder = await extractZip(archive, rootPath, workspace);
        if (!folder || pasteScopeRef.current !== scope) return;
        await tree.refresh(parentOf(archive, rootPath), true);
        setPastedSelection({ scope, paths: [folder] });
      },
      [rootPath, workspace, tree.refresh],
    );

    useEffect(() => {
      if (pastedSelection) {
        setPastedSelection(null);
        if (pastedSelection.scope === pasteScopeRef.current) {
          const visible = pastedSelection.paths.filter((path) =>
            entryIndexByPath.has(path),
          );
          setSelectedPaths(new Set(visible));
          setAnchorPath(visible[visible.length - 1] ?? null);
          return;
        }
      }
      setSelectedPaths((curr) => {
        let changed = false;
        const next = new Set(curr);
        for (const p of curr) {
          if (!entryIndexByPath.has(p)) {
            next.delete(p);
            changed = true;
          }
        }
        return changed ? next : curr;
      });
      if (anchorPath && !entryIndexByPath.has(anchorPath)) setAnchorPath(null);
    }, [entryIndexByPath, anchorPath, pastedSelection]);

    const virtualizer = useVirtualizer({
      count: rows.length,
      getScrollElement: () => scrollRef.current,
      estimateSize: () => ROW_HEIGHT,
      overscan: OVERSCAN,
      getItemKey: (index) => rows[index]?.key ?? index,
    });

    const scrollEntryIntoView = useCallback(
      (path: string) => {
        const index = entryIndexByPath.get(path);
        if (index === undefined) return;
        virtualizer.scrollToIndex(index, { align: "auto" });
      },
      [entryIndexByPath, virtualizer],
    );

    const lastSyncedActivePathRef = useRef<string | null>(null);
    useEffect(() => {
      if (
        !activeFilePath ||
        activeFilePath === lastSyncedActivePathRef.current
      ) {
        return;
      }
      if (!entryIndexByPath.has(activeFilePath)) return;
      lastSyncedActivePathRef.current = activeFilePath;
      collapseSelectionTo(activeFilePath);
      requestAnimationFrame(() => scrollEntryIntoView(activeFilePath));
    }, [
      activeFilePath,
      entryIndexByPath,
      scrollEntryIntoView,
      collapseSelectionTo,
    ]);

    useImperativeHandle(
      ref,
      () => ({
        focus: () => {
          containerRef.current?.focus();
          if (selectedPathsRef.current.size === 0 && entryPaths.length > 0) {
            const first = entryPaths[0];
            collapseSelectionTo(first);
            requestAnimationFrame(() => scrollEntryIntoView(first));
          }
        },
        isFocused: () => {
          const c = containerRef.current;
          if (!c) return false;
          const active = document.activeElement;
          return active instanceof Node && c.contains(active);
        },
        focusSearch: () => {
          setIsSearchOpen(true);
          searchRef.current?.focus();
        },
      }),
      [entryPaths, scrollEntryIntoView, collapseSelectionTo],
    );

    useGlobalShortcuts({
      "explorer.search": () => {
        if (searchRef.current?.isFocused()) {
          setIsSearchOpen(false);
          return;
        }
        setIsSearchOpen(true);
        searchRef.current?.focus();
      },
    });

    if (!rootPath) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
          <HugeiconsIcon
            icon={Folder01Icon}
            size={24}
            strokeWidth={1.5}
            className="text-muted-foreground"
          />
          <div className="text-xs text-muted-foreground">
            No current directory
          </div>
        </div>
      );
    }

    const root = tree.nodes[rootPath];
    const pendingAtRoot =
      tree.pendingCreate?.parentPath === rootPath ? tree.pendingCreate : null;

    const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (tree.renaming || tree.pendingCreate || isSearchOpen) return;
      const target = e.target as HTMLElement;
      if (
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable
      )
        return;

      if (isPasteShortcut(e, IS_MAC)) {
        e.preventDefault();
        void pasteInto(pasteTargetDir(anchorPath, isDirAt, rootPath));
        return;
      }

      if (e.key === RENAME_KEY) {
        if (
          selectedPaths.size > 1 ||
          e.altKey ||
          e.ctrlKey ||
          e.metaKey ||
          e.shiftKey ||
          e.repeat
        )
          return;

        const path =
          target === e.currentTarget
            ? selectedPaths.size === 1
              ? anchorPath
              : null
            : scrollRef.current?.contains(target)
              ? target.closest("[data-fs-path]")?.getAttribute("data-fs-path")
              : null;
        if (!path || !entryIndexByPath.has(path)) return;

        e.preventDefault();
        if (!selectedPaths.has(path)) collapseSelectionTo(path);
        scrollEntryIntoView(path);
        tree.beginRename(path);
        return;
      }

      if (entryPaths.length === 0) return;

      if (e.key === "Escape" && selectedPaths.size > 1) {
        e.preventDefault();
        collapseSelectionTo(anchorPath ?? entryPaths[0]);
        return;
      }

      const currentIdx = anchorPath ? entryPaths.indexOf(anchorPath) : -1;
      const move = (next: number) => {
        const clamped = Math.max(0, Math.min(entryPaths.length - 1, next));
        const path = entryPaths[clamped];
        collapseSelectionTo(path);
        e.currentTarget.focus({ preventScroll: true });
        requestAnimationFrame(() => scrollEntryIntoView(path));
      };

      switch (e.key) {
        case "ArrowDown":
          e.preventDefault();
          move(currentIdx < 0 ? 0 : currentIdx + 1);
          break;
        case "ArrowUp":
          e.preventDefault();
          move(currentIdx < 0 ? entryPaths.length - 1 : currentIdx - 1);
          break;
        case "ArrowRight": {
          if (currentIdx < 0) return;
          e.preventDefault();
          const path = entryPaths[currentIdx];
          const idx = entryIndexByPath.get(path);
          if (idx === undefined) break;
          const row = rows[idx];
          if (row.kind !== "entry") break;
          if (row.isDir) {
            if (!row.isExpanded) tree.toggle(row.path);
            else move(currentIdx + 1);
          }
          break;
        }
        case "ArrowLeft": {
          if (currentIdx < 0) return;
          e.preventDefault();
          const path = entryPaths[currentIdx];
          const idx = entryIndexByPath.get(path);
          if (idx === undefined) break;
          const row = rows[idx];
          if (row.kind !== "entry") break;
          if (row.isDir && row.isExpanded) {
            tree.toggle(row.path);
          } else {
            const parent = row.path.slice(0, row.path.lastIndexOf("/"));
            if (parent && parent !== rootPath) {
              collapseSelectionTo(parent);
              e.currentTarget.focus({ preventScroll: true });
            }
          }
          break;
        }
        case "Enter": {
          if (currentIdx < 0) return;
          e.preventDefault();
          const path = entryPaths[currentIdx];
          const idx = entryIndexByPath.get(path);
          if (idx === undefined) break;
          const row = rows[idx];
          if (row.kind !== "entry") break;
          if (row.isDir) tree.toggle(row.path);
          else onOpenFile(row.path);
          break;
        }
      }
    };

    const renderRow = (row: Row) => {
      switch (row.kind) {
        case "entry":
        case "rename": {
          return (
            <EntryRow
              path={row.path}
              name={row.name}
              isDir={row.isDir}
              isExpanded={row.kind === "entry" ? row.isExpanded : false}
              depth={row.depth}
              actions={rowActions}
              renameInProgress={renameInProgress}
              isSelected={selectedPaths.has(row.path)}
              isRenaming={row.kind === "rename"}
              isDropTarget={dropTargetDir === row.path}
              multiSelectActive={selectedPaths.size > 1}
              onOpenFile={onOpenFile}
              onSelectPath={handleEntrySelect}
              gitStatusCode={row.gitStatusCode}
              gitignored={gitDecorations && row.gitignored}
            />
          );
        }
        case "pending":
          return (
            <PendingRow
              depth={row.depth}
              kind={row.pendingKind}
              onCommit={tree.commitCreate}
              onCancel={tree.cancelCreate}
            />
          );
        case "status":
          return (
            <StatusRow
              depth={row.depth}
              message={row.message}
              tone={row.tone}
            />
          );
      }
    };

    return (
      <div
        ref={containerRef}
        className="flex h-full flex-col outline-none"
        tabIndex={0}
        onKeyDown={handleKeyDown}
      >
        <div className="flex h-8 shrink-0 items-center gap-1 border-b border-border/60 px-2">
          <button
            type="button"
            className="flex flex-1 items-center truncate text-left text-xs font-medium text-foreground/80 outline-none hover:text-foreground"
            title={
              rootPath
                ? `${rootPath} (click to change folder)`
                : "Click to open folder"
            }
            onClick={onOpenFolder}
          >
            <FolderIcon
              name={rootPath ? basename(rootPath) : ""}
              height={15}
              width={15}
              className="mx-1.5 shrink-0"
            />
            <span className="truncate">
              {rootPath ? basename(rootPath) : "Open Folder…"}
            </span>
          </button>

          {onOpenFolder && (
            <Button
              variant="ghost"
              size="icon"
              className="size-6 text-muted-foreground hover:text-foreground"
              onClick={onOpenFolder}
              title="Open folder"
              aria-label="Open folder"
            >
              <HugeiconsIcon icon={Folder01Icon} size={13} strokeWidth={2} />
            </Button>
          )}

          <Button
            variant="ghost"
            size="icon"
            className="size-6 text-muted-foreground hover:text-foreground"
            onClick={() => setIsSearchOpen((v) => !v)}
            title="Search files"
            aria-label="Search files"
          >
            <HugeiconsIcon icon={Search01Icon} size={13} strokeWidth={2} />
          </Button>

          <Button
            variant="ghost"
            size="icon"
            className="size-6 text-muted-foreground hover:text-foreground"
            onClick={() => rootPath && tree.beginCreate(rootPath, "file")}
            disabled={!rootPath}
            title="New file"
          >
            <HugeiconsIcon icon={FileAddIcon} size={13} strokeWidth={2} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-6 text-muted-foreground hover:text-foreground"
            onClick={() => rootPath && tree.beginCreate(rootPath, "dir")}
            disabled={!rootPath}
            title="New folder"
          >
            <HugeiconsIcon icon={FolderAddIcon} size={13} strokeWidth={2} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-6 text-muted-foreground hover:text-foreground"
            onClick={() => rootPath && tree.refresh(rootPath)}
            disabled={!rootPath}
            title="Refresh"
          >
            <HugeiconsIcon icon={Refresh01Icon} size={12} strokeWidth={2} />
          </Button>
        </div>

        <ExplorerSearch
          ref={searchRef}
          rootPath={rootPath}
          onOpenFile={onOpenFile}
          open={isSearchOpen}
          onRequestClose={() => setIsSearchOpen(false)}
          onActiveChange={setIsSearchActive}
          onRevealInTerminal={onRevealInTerminal}
          onOpenInSourceControl={onOpenInSourceControl}
          onOpenGitHistory={onOpenGitHistory}
          onAttachToAgent={onAttachToAgent}
        />

        {!isSearchActive ? (
          <ContextMenu
            onOpenChange={(open) => {
              if (!open) setDeleteConfirm(false);
            }}
          >
            <ContextMenuTrigger asChild>
              <div
                ref={scrollRef}
                data-explorer-drop=""
                className={cn(
                  "terax-visible-scrollbar min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable]",
                  rootIsDropTarget &&
                    "rounded-sm ring-1 ring-inset ring-primary/50",
                )}
                onPointerDown={dnd.onPointerDown}
                onClickCapture={dnd.onClickCapture}
                onDragOver={(e) => {
                  if (
                    !isRemoteRuntime() ||
                    !rootPath ||
                    !e.dataTransfer.types.includes("Files")
                  ) {
                    return;
                  }
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "copy";
                  setWebDropTarget(
                    folderUnderPointer(e.clientX, e.clientY, rootPath, isDirAt),
                  );
                }}
                onDragLeave={() => setWebDropTarget(null)}
                onDrop={(e) => {
                  if (!isRemoteRuntime() || !rootPath) return;
                  const target =
                    webDropTarget ??
                    folderUnderPointer(e.clientX, e.clientY, rootPath, isDirAt) ??
                    rootPath;
                  setWebDropTarget(null);
                  if (!e.dataTransfer.types.includes("Files")) return;
                  e.preventDefault();
                  void (async () => {
                    const entries = await collectDropEntries(e.dataTransfer);
                    const plan = planFromEntries(entries);
                    if (plan.files.length === 0 && plan.dirs.length === 0) return;
                    await startUpload(plan, target);
                  })();
                }}
                onContextMenuCapture={(e) => {
                  const el = (e.target as HTMLElement).closest<HTMLElement>(
                    "[data-fs-path]",
                  );
                  const path = el?.getAttribute("data-fs-path") ?? null;
                  const idx =
                    path != null ? entryIndexByPath.get(path) : undefined;
                  const row = idx !== undefined ? rows[idx] : undefined;
                  if (row && row.kind === "entry") {
                    const sel = selectedPathsRef.current;
                    const isBatch = sel.has(row.path) && sel.size > 1;
                    if (!isBatch) collapseSelectionTo(row.path);
                    setMenuIsBatch(isBatch);
                    setMenuTarget({
                      path: row.path,
                      name: row.name,
                      isDir: row.isDir,
                    });
                  } else {
                    setMenuIsBatch(false);
                    setMenuTarget(null);
                  }
                  setDeleteConfirm(false);
                  setMenuNonce((n) => n + 1);
                }}
              >
                {!rootPath ? (
                  <div className="flex flex-col items-center justify-center gap-3 p-6 text-center text-xs text-muted-foreground">
                    <span>No folder open in this workspace</span>
                    {onOpenFolder && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={onOpenFolder}
                        className="h-7 gap-1.5 text-xs text-foreground"
                      >
                        <HugeiconsIcon icon={Folder01Icon} size={13} strokeWidth={2} />
                        Open Folder…
                      </Button>
                    )}
                  </div>
                ) : (
                  <>
                    {pendingAtRoot ? (
                      <div
                        className="flex h-6 w-full min-w-0 items-center gap-2 px-1.5 text-[13px]"
                        style={{ paddingLeft: 6 }}
                      >
                        <span className="size-3.5 shrink-0" />
                        {pendingAtRoot.kind === "dir" ? (
                          <FolderIcon
                            name=""
                            className="size-4 shrink-0 opacity-70"
                          />
                        ) : (
                          <FileIcon
                            name="untitled"
                            className="size-4 shrink-0 opacity-70"
                          />
                        )}
                        <InlineInput
                          initial=""
                          placeholder={
                            pendingAtRoot.kind === "dir" ? "New folder" : "New file"
                          }
                          onCommit={tree.commitCreate}
                          onCancel={tree.cancelCreate}
                        />
                      </div>
                    ) : null}
                    {root?.status === "loading" && (
                      <div className="px-3 py-2 text-[11px] text-muted-foreground">
                        Loading…
                      </div>
                    )}
                    {root?.status === "error" && (
                      <div className="px-3 py-2 text-[11px] text-destructive">
                        {root.message}
                      </div>
                    )}
                    {root?.status === "loaded" ? (
                      <div
                        style={{
                          height: virtualizer.getTotalSize(),
                          position: "relative",
                          width: "100%",
                        }}
                      >
                        {virtualizer.getVirtualItems().map((virtualRow) => {
                          const row = rows[virtualRow.index];
                          if (!row) return null;
                          return (
                            <div
                              key={virtualRow.key}
                              data-virtual-row-index={virtualRow.index}
                              style={{
                                position: "absolute",
                                top: 0,
                                left: 0,
                                width: "100%",
                                height: virtualRow.size,
                                transform: `translateY(${virtualRow.start}px)`,
                              }}
                            >
                              {renderRow(row)}
                            </div>
                          );
                        })}
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            </ContextMenuTrigger>
            <ContextMenuContent
              key={menuNonce}
              className={COMPACT_CONTENT}
              onCloseAutoFocus={(e) => {
                if (tree.renaming || tree.pendingCreate) e.preventDefault();
              }}
            >
              {menuTarget && menuIsBatch ? (
                <>
                  {downloadMenuItem(isRemoteRuntime(), menuTarget, true) ? (
                    <ContextMenuItem
                      className={COMPACT_ITEM}
                      onSelect={() =>
                        void downloadPaths(
                          [...selectedPathsRef.current],
                          currentWorkspaceEnv(),
                        ).catch((error) =>
                          toast.error("Couldn't start the download", {
                            description: String(error),
                          }),
                        )
                      }
                    >
                      Download as zip
                    </ContextMenuItem>
                  ) : null}
                  <ContextMenuItem
                    className={COMPACT_ITEM}
                    variant="destructive"
                    onSelect={(e) => {
                      if (deleteConfirm) {
                        void tree.deletePaths([...selectedPathsRef.current]);
                      } else {
                        // Keep the menu open on the first click so the user
                        // can confirm; let it close normally on the second.
                        e.preventDefault();
                        setDeleteConfirm(true);
                      }
                    }}
                  >
                    {deleteConfirm
                      ? "Click again to confirm"
                      : `Delete ${selectedPaths.size} items`}
                  </ContextMenuItem>
                </>
              ) : menuTarget ? (
                <>
                  {!menuTarget.isDir && (
                    <ContextMenuItem
                      className={COMPACT_ITEM}
                      onSelect={() => onOpenFile(menuTarget.path, true)}
                    >
                      Open
                    </ContextMenuItem>
                  )}
                  {!menuTarget.isDir && onOpenFileToSide && (
                    <ContextMenuItem
                      className={COMPACT_ITEM}
                      onSelect={() => onOpenFileToSide(menuTarget.path)}
                    >
                      Open to the Side
                    </ContextMenuItem>
                  )}
                  {menuTarget.isDir && onRevealInTerminal && (
                    <ContextMenuItem
                      className={COMPACT_ITEM}
                      onSelect={() => onRevealInTerminal(menuTarget.path)}
                    >
                      Open in Terminal
                    </ContextMenuItem>
                  )}
                  {menuTarget.isDir && onOpenInSourceControl && (
                    <ContextMenuItem
                      className={COMPACT_ITEM}
                      onSelect={() => onOpenInSourceControl(menuTarget.path)}
                    >
                      Open in Source Control
                    </ContextMenuItem>
                  )}
                  {menuTarget.isDir && onOpenGitHistory && (
                    <ContextMenuItem
                      className={COMPACT_ITEM}
                      onSelect={() => onOpenGitHistory(menuTarget.path)}
                    >
                      Open Git History
                    </ContextMenuItem>
                  )}
                  {onServeLive &&
                    (menuTarget.isDir || isLiveServerPage(menuTarget.path)) && (
                      <ContextMenuItem
                        className={COMPACT_ITEM}
                        onSelect={() => onServeLive(menuTarget.path)}
                      >
                        Serve with Live Server
                      </ContextMenuItem>
                    )}
                  {isRemoteRuntime() && showsUploadItems(true, menuTarget) ? (
                    <>
                      <ContextMenuItem
                        className={COMPACT_ITEM}
                        onSelect={() =>
                          pickUpload(
                            menuTarget.isDir
                              ? menuTarget.path
                              : parentOf(menuTarget.path, rootPath),
                            "files",
                          )
                        }
                      >
                        Upload files…
                      </ContextMenuItem>
                      <ContextMenuItem
                        className={COMPACT_ITEM}
                        title="Empty folders only arrive by drag and drop."
                        onSelect={() =>
                          pickUpload(
                            menuTarget.isDir
                              ? menuTarget.path
                              : parentOf(menuTarget.path, rootPath),
                            "folder",
                          )
                        }
                      >
                        Upload folder…
                      </ContextMenuItem>
                    </>
                  ) : null}
                  {downloadMenuItem(isRemoteRuntime(), menuTarget, false) ? (
                    <ContextMenuItem
                      className={COMPACT_ITEM}
                      onSelect={() =>
                        void downloadPaths(
                          [menuTarget.path],
                          currentWorkspaceEnv(),
                        ).catch((error) =>
                          toast.error("Couldn't start the download", {
                            description: String(error),
                          }),
                        )
                      }
                    >
                      {menuTarget.isDir ? "Download as zip" : "Download"}
                    </ContextMenuItem>
                  ) : null}
                  {!menuTarget.isDir && isZipPath(menuTarget.path) ? (
                    <ContextMenuItem
                      className={COMPACT_ITEM}
                      onSelect={() => void extractHere(menuTarget.path)}
                    >
                      Extract Here
                    </ContextMenuItem>
                  ) : null}
                  {!isRemoteRuntime() ? (
                    <ContextMenuItem
                      className={COMPACT_ITEM}
                      onSelect={() => void revealInFinder(menuTarget.path)}
                    >
                      Reveal in Finder
                    </ContextMenuItem>
                  ) : null}
                  <ContextMenuSeparator />
                  <ContextMenuItem
                    className={COMPACT_ITEM}
                    onSelect={() =>
                      tree.beginCreate(
                        menuTarget.isDir
                          ? menuTarget.path
                          : parentOf(menuTarget.path, rootPath),
                        "file",
                      )
                    }
                  >
                    New File
                  </ContextMenuItem>
                  <ContextMenuItem
                    className={COMPACT_ITEM}
                    onSelect={() =>
                      tree.beginCreate(
                        menuTarget.isDir
                          ? menuTarget.path
                          : parentOf(menuTarget.path, rootPath),
                        "dir",
                      )
                    }
                  >
                    New Folder
                  </ContextMenuItem>
                  <ContextMenuItem
                    className={COMPACT_ITEM}
                    onSelect={() =>
                      void pasteInto(
                        menuTarget.isDir
                          ? menuTarget.path
                          : parentOf(menuTarget.path, rootPath),
                      )
                    }
                  >
                    Paste
                    <ContextMenuShortcut>{PASTE_HINT}</ContextMenuShortcut>
                  </ContextMenuItem>
                  <ContextMenuSeparator />
                  <ContextMenuItem
                    className={COMPACT_ITEM}
                    onSelect={() => void copyToClipboard(menuTarget.path)}
                  >
                    Copy Path
                  </ContextMenuItem>
                  <ContextMenuItem
                    className={COMPACT_ITEM}
                    onSelect={() =>
                      void copyToClipboard(
                        relativePath(rootPath, menuTarget.path),
                      )
                    }
                  >
                    Copy Relative Path
                  </ContextMenuItem>
                  <ContextMenuSeparator />
                  <ContextMenuItem
                    className={COMPACT_ITEM}
                    onSelect={() => onAttachToAgent?.(menuTarget.path)}
                  >
                    Attach to Agent
                  </ContextMenuItem>
                  <ContextMenuSeparator />
                  <ContextMenuItem
                    className={COMPACT_ITEM}
                    disabled={renameInProgress}
                    onSelect={() => tree.beginRename(menuTarget.path)}
                  >
                    Rename
                    <ContextMenuShortcut>{RENAME_KEY}</ContextMenuShortcut>
                  </ContextMenuItem>
                  <ContextMenuItem
                    className={COMPACT_ITEM}
                    onSelect={() =>
                      void pasteInto(parentOf(menuTarget.path, rootPath), [
                        menuTarget.path,
                      ])
                    }
                  >
                    Duplicate
                  </ContextMenuItem>
                  <ContextMenuItem
                    className={COMPACT_ITEM}
                    variant="destructive"
                    onSelect={(e) => {
                      if (deleteConfirm) {
                        void tree.deletePath(menuTarget.path);
                      } else {
                        // Keep the menu open on the first click so the user
                        // can confirm; let it close normally on the second.
                        e.preventDefault();
                        setDeleteConfirm(true);
                      }
                    }}
                  >
                    {deleteConfirm ? "Click again to confirm" : "Delete"}
                  </ContextMenuItem>
                </>
              ) : (
                <>
                  {onOpenFolder && (
                    <ContextMenuItem
                      className={COMPACT_ITEM}
                      onSelect={onOpenFolder}
                    >
                      Open Folder…
                    </ContextMenuItem>
                  )}
                  {rootPath && onRevealInTerminal && (
                    <ContextMenuItem
                      className={COMPACT_ITEM}
                      onSelect={() => onRevealInTerminal(rootPath)}
                    >
                      Open in Terminal
                    </ContextMenuItem>
                  )}
                  {rootPath && onOpenInSourceControl && (
                    <ContextMenuItem
                      className={COMPACT_ITEM}
                      onSelect={() => onOpenInSourceControl(rootPath)}
                    >
                      Open in Source Control
                    </ContextMenuItem>
                  )}
                  {rootPath && onOpenGitHistory && (
                    <ContextMenuItem
                      className={COMPACT_ITEM}
                      onSelect={() => onOpenGitHistory(rootPath)}
                    >
                      Open Git History
                    </ContextMenuItem>
                  )}
                  {rootPath && onServeLive && (
                    <ContextMenuItem
                      className={COMPACT_ITEM}
                      onSelect={() => onServeLive(rootPath)}
                    >
                      Serve with Live Server
                    </ContextMenuItem>
                  )}
                  {rootPath && showsUploadItems(isRemoteRuntime(), null) && (
                    <>
                      <ContextMenuItem
                        className={COMPACT_ITEM}
                        onSelect={() => pickUpload(rootPath, "files")}
                      >
                        Upload files…
                      </ContextMenuItem>
                      <ContextMenuItem
                        className={COMPACT_ITEM}
                        title="Empty folders only arrive by drag and drop."
                        onSelect={() => pickUpload(rootPath, "folder")}
                      >
                        Upload folder…
                      </ContextMenuItem>
                    </>
                  )}
                  {rootPath && !isRemoteRuntime() && (
                    <ContextMenuItem
                      className={COMPACT_ITEM}
                      onSelect={() => void revealInFinder(rootPath)}
                    >
                      Reveal in Finder
                    </ContextMenuItem>
                  )}
                  {rootPath && <ContextMenuSeparator />}
                  {rootPath && (
                    <>
                      <ContextMenuItem
                        className={COMPACT_ITEM}
                        onSelect={() => tree.beginCreate(rootPath, "file")}
                      >
                        New File
                      </ContextMenuItem>
                      <ContextMenuItem
                        className={COMPACT_ITEM}
                        onSelect={() => tree.beginCreate(rootPath, "dir")}
                      >
                        New Folder
                      </ContextMenuItem>
                      <ContextMenuItem
                        className={COMPACT_ITEM}
                        onSelect={() => void pasteInto(rootPath)}
                      >
                        Paste
                        <ContextMenuShortcut>{PASTE_HINT}</ContextMenuShortcut>
                      </ContextMenuItem>
                      <ContextMenuSeparator />
                      <ContextMenuItem
                        className={COMPACT_ITEM}
                        onSelect={() => void copyToClipboard(rootPath)}
                      >
                        Copy Path
                      </ContextMenuItem>
                      <ContextMenuItem
                        className={COMPACT_ITEM}
                        onSelect={() => tree.refresh(rootPath)}
                      >
                        Refresh
                      </ContextMenuItem>
                    </>
                  )}
                </>
              )}
            </ContextMenuContent>
          </ContextMenu>
        ) : null}

        <input
          ref={filesInputRef}
          type="file"
          multiple
          hidden
          onChange={() => onPicked(filesInputRef.current)}
        />
        <input
          ref={folderInputRef}
          type="file"
          hidden
          onChange={() => onPicked(folderInputRef.current)}
        />
        {transfer ? (
          <TransferToast
            name={transfer.name}
            done={transfer.done}
            total={transfer.total}
            startedAt={transfer.startedAt}
            now={transferNow}
            status={transfer.status}
            message={transfer.message}
            onCancel={() => transferAbortRef.current?.abort()}
            onDismiss={() => setTransfer(null)}
          />
        ) : null}

        {dnd.dragLabel ? (
          <div
            ref={dnd.ghostRef}
            className="pointer-events-none fixed left-0 top-0 z-50 flex items-center gap-1.5 rounded-sm border border-border/70 bg-card/95 px-2 py-1 text-[12px] text-foreground shadow-md"
          >
            {dnd.dragLabel}
          </div>
        ) : null}
      </div>
    );
  }),
);
