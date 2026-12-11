import { invoke } from "@tauri-apps/api/core";

/** What Settings shows about the terminal host (Phase 5, Task 5.6). */
export type HostStatus = {
  enabled: boolean;
  running: boolean;
  version: string | null;
  instance: string | null;
  shells: number;
  reason: string | null;
};

/** A shell the host holds that no window is showing (Task 5.2). */
export type DetachedShell = {
  id: number;
  cwd: string | null;
  title: string | null;
  agent: string | null;
  startedMs: number;
};

export const hostStatus = () => invoke<HostStatus>("host_status");

export const setHostEnabled = (enabled: boolean) =>
  invoke<HostStatus>("host_set_enabled", { enabled });

export const hostStopAll = () => invoke<number>("host_stop_all");

export const hostDetached = () => invoke<DetachedShell[]>("host_detached");

/** What the Settings row shows about the host. */
export type HostRowState =
  | { kind: "loading" }
  | { kind: "ok"; status: HostStatus }
  | { kind: "error"; message: string };

/**
 * The row tells a failed or refused read apart from a build with no host:
 * the error text wins, and "not available in this build" is only a status
 * that says so itself (`reason`).
 */
export function hostRowText(state: HostRowState): string {
  switch (state.kind) {
    case "loading":
      return "";
    case "error":
      return `couldn't read status: ${state.message}`;
    case "ok": {
      const { status } = state;
      if (status.running) {
        return `${status.shells} running${status.version ? ` · v${status.version}` : ""}`;
      }
      return status.reason ?? "not running";
    }
  }
}
