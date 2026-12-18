import { formatDroppedPaths } from "@/features/terminal/lib/quoteShellPath";
import { toast } from "@/ui/toast";
import { createSignal } from "solid-js";
import { sendInput } from "../api";
import { encodeTerminalPaste } from "@/features/terminal/ghostty/input/terminalInputEncoding";

type RemotePty = {
  ptyId: number;
  documentNonce: string;
  session?: string;
};

const leaves = new Map<number, RemotePty>();

export function registerRemotePty(leafId: number, info: RemotePty): () => void {
  leaves.set(leafId, info);
  return () => {
    const current = leaves.get(leafId);
    if (current && current.ptyId === info.ptyId) leaves.delete(leafId);
  };
}

function leafAt(x: number, y: number): number | null {
  const leaf = document
    .elementFromPoint(x, y)
    ?.closest<HTMLElement>("[data-terminal-drop-leaf]");
  if (!leaf) return null;
  const id = Number(leaf.dataset.terminalDropLeaf);
  return Number.isSafeInteger(id) ? id : null;
}

/** In-app drag target for /app/ terminals: pastes quoted paths into the PTY. */
export function createRemoteTerminalFileDrop() {
  const [target, setTarget] = createSignal<number | null>(null);

  function updateTarget(x: number, y: number) {
    const leaf = leafAt(x, y);
    setTarget(leaf);
    return leaf !== null;
  }
  function clearTarget() {
    setTarget(null);
  }
  function dropPath(paths: string[], x: number, y: number) {
    clearTarget();
    const leaf = leafAt(x, y);
    if (leaf === null || !paths.length) return false;
    const pty = leaves.get(leaf);
    if (!pty) return false;
    // Remote shells are server-side; quote for POSIX. (Windows remote shells
    // would need shell detection; none exist today.)
    const text = formatDroppedPaths(paths, "posix");
    const encoded = encodeTerminalPaste(text, true);
    const bytes = new TextEncoder().encode(encoded);
    void sendInput(pty.ptyId, bytes, pty.documentNonce, pty.session).catch(
      (error: unknown) => {
        toast.error(String(error));
      },
    );
    return true;
  }
  return { target, updateTarget, dropPath, clearTarget };
}

export function submitRemoteCommand(leafId: number, text: string): void {
  const pty = leaves.get(leafId);
  if (!pty) return;
  const data = `${text}\r`;
  void sendInput(pty.ptyId, new TextEncoder().encode(data), pty.documentNonce, pty.session).catch(
    (error: unknown) => {
      toast.error(String(error));
    },
  );
}

export function interruptRemoteCommand(leafId: number): void {
  const pty = leaves.get(leafId);
  if (!pty) return;
  void sendInput(pty.ptyId, new Uint8Array([3]), pty.documentNonce, pty.session).catch(
    (error: unknown) => {
      toast.error(String(error));
    },
  );
}
