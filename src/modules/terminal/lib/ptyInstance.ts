import { invoke } from "@tauri-apps/api/core";

let cached: Promise<string> | null = null;

/**
 * Identifies this process's PTY id space. PTY ids restart at 1 in every
 * process, so a saved layout's PTY id only counts when its `ptyInstance`
 * matches this one. Read-classed, so a browser's persistence may ask too.
 */
export function getPtyInstanceId(): Promise<string> {
  if (!cached) {
    cached = invoke<string>("pty_instance_id").catch((error) => {
      // Let a later flush retry rather than pinning the failure.
      cached = null;
      throw error;
    });
  }
  return cached;
}

/**
 * `getPtyInstanceId`, tried again after each of `delaysMs` (a browser page's
 * link can blink while it boots). Null once every try failed.
 */
export async function waitForPtyInstanceId(
  delaysMs: readonly number[] = [500, 1000, 2000, 4000],
): Promise<string | null> {
  for (const delay of [...delaysMs, -1]) {
    try {
      return await getPtyInstanceId();
    } catch {
      if (delay < 0) return null;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  return null;
}
