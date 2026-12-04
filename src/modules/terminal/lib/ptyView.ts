import { invoke } from "@tauri-apps/api/core";

/**
 * Shows a running shell in this window: takes its lease and returns the
 * history to rebuild the terminal from (`pty_view`). Null when the shell is
 * gone (it exited, or belonged to an earlier run); the pane then starts a
 * fresh one. Any other failure (the page's link dropped, the stream is not
 * open yet) throws: the shell still runs, and a new one would replace it.
 */
export async function viewPty(ptyId: number): Promise<PtyReplayPayload | null> {
  try {
    const [replay] = await invoke<PtyReplayPayload[]>("pty_view", {
      ids: [ptyId],
    });
    return replay ?? null;
  } catch (error) {
    // `view_ptys` in `pty/mod.rs`: the one answer that means the shell is gone.
    const message = error instanceof Error ? error.message : String(error);
    if (!/^no terminal \d+$/.test(message)) throw error;
    console.warn(`[terax] pty_view ${ptyId}: shell gone, starting a new one`);
    return null;
  }
}

/** This window no longer shows these shells; they keep running. */
export function dropPtyViews(ptyIds: number[]): void {
  if (ptyIds.length === 0) return;
  void invoke("pty_view_drop", { ids: ptyIds }).catch(() => undefined);
}

export type PtyReplayEvent =
  | { kind: "output"; data: string }
  | { kind: "resize"; cols: number; rows: number };

export type PtyReplayPayload = {
  ptyId: number;
  cols: number;
  rows: number;
  attachToken: string;
  leaseEpoch: string;
  /**
   * Stream offset of the first live data frame after `events`. The backend
   * rebases the PTY's output stream here when it snapshots the history, so the
   * receiver must start counting from it, not from zero.
   */
  streamOffset?: number;
  events: PtyReplayEvent[];
};

export type PtyAttachmentRef = {
  ptyId: number;
  checkpoint: string;
  cols: number;
  rows: number;
};

export function decodeReplayOutput(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Replays history into a live view's model without answering it. Replayed
 * output still holds the queries programs once sent (device attributes,
 * XTVERSION, cursor position); the programs that asked are long gone, so a
 * fresh answer would reach the shell and print as text.
 */
export function replayWithoutReplies(
  model: {
    write(bytes: Uint8Array): void;
    resize(cols: number, rows: number): void;
    setReplySink(sink: ((bytes: Uint8Array) => void) | null): void;
  },
  events: PtyReplayEvent[],
  sink: (bytes: Uint8Array) => void,
): void {
  model.setReplySink(() => {});
  try {
    applyReplayEvents(model, events);
  } finally {
    model.setReplySink(sink);
  }
}

export function applyReplayEvents(
  model: {
    write(bytes: Uint8Array): void;
    resize(cols: number, rows: number): void;
  },
  events: PtyReplayEvent[],
): void {
  for (const event of events) {
    if (event.kind === "output") {
      model.write(decodeReplayOutput(event.data));
      continue;
    }
    if (
      !Number.isSafeInteger(event.cols) ||
      !Number.isSafeInteger(event.rows) ||
      event.cols <= 0 ||
      event.rows <= 0
    ) {
      throw new Error("invalid replay resize");
    }
    model.resize(event.cols, event.rows);
  }
}
