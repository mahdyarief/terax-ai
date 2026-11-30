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
