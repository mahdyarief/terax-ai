// I-owned wrapper: generated bindings stay the wire source; mutating
// workspace commands gain the rendered document's stamp here so existing
// callers never issue a stale action under a newer global stamp. The
// stamp comes from the published workspace view (`stamp` field). On a
// revision conflict the caller must refetch and deliberately reapply —
// this wrapper does not silently retry under a fresh stamp.
export * from "@/core/bindings";
import {
  commands as generated,
  type ClosePlan_Serialize,
  type ClosePlan,
  type CloseTarget,
  type PaneAction_Deserialize,
  type Stamp,
  type WorkspaceCommand_Deserialize,
  type WorkspaceEnv,
} from "@/core/bindings";
import { useTopic } from "@/core/state";
import { createMemo, untrack, type Accessor } from "solid-js";
import type { WorkspaceView_Serialize } from "@/core/bindings";

/** Accessor for the current document stamp, or null before first publish. */
export function useWorkspaceStamp(): Accessor<Stamp | null> {
  const workspace = useTopic("workspace") as {
    value?: WorkspaceView_Serialize;
  };
  return createMemo(() => {
    const stamp = (workspace.value as { stamp?: Stamp } | undefined)?.stamp;
    return stamp ?? null;
  });
}

/**
 * Module-level last-rendered stamp mirror. Mutating helpers below read it
 * untracked at call time; `setRenderedStamp` is called by the workspace
 * projection effect in App/main. Defaults to null (fail closed).
 */
let renderedStamp: Stamp | null = null;
export function renderedWorkspaceStamp(): Stamp | null {
  return renderedStamp;
}
export function setRenderedWorkspaceStamp(stamp: Stamp | null): void {
  renderedStamp = stamp;
}

function requireStamp(): Stamp {
  const stamp = renderedStamp;
  if (!stamp) {
    throw new Error(
      "workspace stamp is not available yet; refetch the workspace projection first",
    );
  }
  return stamp;
}

export const commands = {
  ...generated,
  workspaceCommand(
    command: WorkspaceCommand_Deserialize,
    base?: Stamp,
    options?: Parameters<typeof generated.workspaceCommand>[2],
  ) {
    return generated.workspaceCommand(command, base ?? requireStamp(), options);
  },
  workspacePane(
    tabId: number,
    action: PaneAction_Deserialize,
    base?: Stamp,
    options?: Parameters<typeof generated.workspacePane>[3],
  ) {
    return generated.workspacePane(tabId, action, base ?? requireStamp(), options);
  },
  workspaceSwitchEnvironment(
    spaceId: string,
    env: WorkspaceEnv,
    base?: Stamp,
    options?: Parameters<typeof generated.workspaceSwitchEnvironment>[3],
  ) {
    return generated.workspaceSwitchEnvironment(
      spaceId,
      env,
      base ?? requireStamp(),
      options,
    );
  },
  workspaceClosePlan(target: CloseTarget, options?: Parameters<typeof generated.workspaceClosePlan>[1]) {
    return generated.workspaceClosePlan(target, options) as Promise<ClosePlan>;
  },
  workspaceClose(confirmed: ClosePlan, options?: Parameters<typeof generated.workspaceClose>[1]) {
    const base = (confirmed as ClosePlan_Serialize).base;
    const planned: ClosePlan_Serialize = base === null ? { ...confirmed, base: undefined } : (confirmed as ClosePlan_Serialize);
    const withStamp: ClosePlan_Serialize = planned.base ? planned : { ...planned, base: renderedStamp ?? undefined };
    return generated.workspaceClose(withStamp, options);
  },
};

export { untrack };
