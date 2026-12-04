import { invoke } from "@tauri-apps/api/core";
import type { PtyReplayPayload } from "./ptyHandoff";

/**
 * Shows a running shell in this window: takes its lease and returns the
 * history to rebuild the terminal from (`pty_view`). Null when the shell is
 * gone (it exited, or belonged to an earlier run); the pane then starts a
 * fresh one.
 */
export async function viewPty(ptyId: number): Promise<PtyReplayPayload | null> {
  try {
    const [replay] = await invoke<PtyReplayPayload[]>("pty_view", {
      ids: [ptyId],
    });
    return replay ?? null;
  } catch (error) {
    console.warn(
      `[terax] pty_view ${ptyId} failed, starting a new shell:`,
      error,
    );
    return null;
  }
}

/** This window no longer shows these shells; they keep running. */
export function dropPtyViews(ptyIds: number[]): void {
  if (ptyIds.length === 0) return;
  void invoke("pty_view_drop", { ids: ptyIds }).catch(() => undefined);
}
