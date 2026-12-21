import { commands } from "@/core/commands";
import { isRemoteWorkspace } from "@/core/remoteWorkspace";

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
  activity: "running" | "unknown";
  instance: string;
};

export const hostStatus = () => commands.hostStatus();

export const setHostEnabled = (enabled: boolean) =>
  commands.hostSetEnabled(enabled);

export const hostStopAll = () => commands.hostStopAll();

export const hostDetached = (): Promise<DetachedShell[]> =>
  isRemoteWorkspace() ? Promise.resolve([]) : commands.hostDetached();

export const hostStopDetached = (shell: DetachedShell) =>
  commands.hostStopDetached(shell.id, shell.startedMs, shell.instance);

export const hostStopAllDetached = (shells: readonly DetachedShell[]) =>
  commands.hostStopAllDetached(
    shells.map(({ id, startedMs, instance }) => ({ id, startedMs, instance })),
  );

export const hostReattachDetached = (shell: DetachedShell) =>
  commands.hostReattachDetached(shell.id, shell.startedMs, shell.instance);

/** What the Settings row shows about the host. */
export type HostRowState =
  | { kind: "loading" }
  | { kind: "ok"; status: HostStatus }
  | { kind: "error"; message: string };

/** The row tells a failed or refused read apart from a build with no host. */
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
