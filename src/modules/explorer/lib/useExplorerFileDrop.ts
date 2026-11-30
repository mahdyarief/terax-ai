import { nativeDropClientPoint } from "@/lib/nativeDropPoint";
import { IS_WINDOWS } from "@/lib/platform";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { currentWorkspaceEnv } from "@/modules/workspace";
import { reportCopyFailures, type CopyResult } from "@/modules/explorer/lib/clipboardPaste";
import { dropTargetDir } from "@/modules/explorer/lib/dropTarget";

type Options = {
  rootPath: string | null;
  /** No webview drag-drop listener while false (explorer not on screen). */
  enabled?: boolean;
  isDir: (path: string) => boolean | undefined;
  onCopied: (destDir: string) => void;
};

// Accepts files dropped from the OS onto an explorer folder (copy, not move),
// via Tauri's native drag-drop. One webview-level listener; ignores drops that
// land outside the explorer (the terminal handles its own).
export function useExplorerFileDrop({
  rootPath,
  enabled = true,
  isDir,
  onCopied,
}: Options) {
  const [targetDir, setTargetDir] = useState<string | null>(null);
  const optsRef = useRef({ rootPath, isDir, onCopied });
  optsRef.current = { rootPath, isDir, onCopied };

  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;

    void getCurrentWebview()
      .onDragDropEvent((e) => {
        const p = e.payload;
        const { rootPath, isDir, onCopied } = optsRef.current;
        if (p.type === "leave") {
          setTargetDir(null);
          return;
        }
        const { x, y } = nativeDropClientPoint(
          p.position,
          IS_WINDOWS,
          window.devicePixelRatio,
        );
        const dir = dropTargetDir(x, y, rootPath, isDir);
        if (p.type === "enter" || p.type === "over") {
          setTargetDir(dir);
          return;
        }
        if (p.type === "drop") {
          setTargetDir(null);
          if (!rootPath || !dir || p.paths.length === 0) return;
          const workspace = currentWorkspaceEnv();
          void invoke<CopyResult>("fs_copy", {
            sources: p.paths,
            destDir: dir,
            root: rootPath,
            workspace,
          })
            .then(reportCopyFailures)
            .catch((err) => toast.error(`Copy failed: ${String(err)}`))
            .finally(() => {
              if (
                !disposed &&
                optsRef.current.rootPath === rootPath &&
                currentWorkspaceEnv() === workspace
              )
                onCopied(dir);
            });
        }
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch((err) =>
        console.error("[terax] explorer drop listen failed:", err),
      );

    return () => {
      disposed = true;
      setTargetDir(null);
      unlisten?.();
    };
  }, [enabled]);

  return { externalTargetDir: targetDir };
}
