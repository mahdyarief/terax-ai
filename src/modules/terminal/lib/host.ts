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
