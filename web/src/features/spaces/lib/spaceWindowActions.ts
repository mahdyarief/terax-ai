import { commands, renderedWorkspaceStamp } from "@/core/commands";
import { toast } from "@/ui/toast";
import { invoke } from "@tauri-apps/api/core";
import { workspaceAction } from "@/features/tabs/workspaceAction";
import {
  canOpenInWindow,
  describeSpaceHost,
  isSpaceWindow,
  relayDeviceId,
  pickFallbackSpace,
  planOpenInWindow,
} from "./windows";

type Space = { id: string; name: string; view?: string | null };

export async function describeHost(host: string, windowLabel: string): Promise<string> {
  try {
    const devices = await invoke<{ id: string; name: string }[]>("remote_devices_list");
    return describeSpaceHost(host, devices, windowLabel);
  } catch {
    return describeSpaceHost(host, [], windowLabel);
  }
}

export async function bringBackSpace(args: {
  space: Space;
  windowLabel: string;
  onEnd(): void;
}) {
  const { space, windowLabel, onEnd } = args;
  try {
    const stamp = renderedWorkspaceStamp();
    if (!stamp) throw new Error("workspace stamp is not available yet");
    await commands.workspaceSetSpaceView(space.id, windowLabel, stamp);
    await workspaceAction({ kind: "switchSpace", spaceId: space.id });
    toast.dismiss(`space-transfer-${space.id}`);
  } catch (e) {
    toast.error(`Could not bring ${space.name} here`, {
      id: `space-transfer-${space.id}`,
      description: String((e as Error)?.message ?? e),
      action: { label: "Retry", onClick: () => void bringBackSpace({ space, windowLabel, onEnd }) },
    });
  } finally {
    onEnd();
  }
}

export async function openSpaceInWindow(args: {
  space: Space;
  spaces: readonly Space[];
  activeId: string | null;
  windowLabel: string;
  onBegin(): void;
  onEnd(): void;
  onAskMove(): void;
}) {
  const { space, spaces, activeId, windowLabel, onBegin, onEnd, onAskMove } = args;
  const plan = planOpenInWindow({ spaceId: space.id, view: space.view ?? "main" }, windowLabel);
  if (!plan) return;
  if (plan.kind === "focus") {
    const isRemoteOther =
      plan.windowLabel.startsWith("remote-") &&
      plan.windowLabel !== windowLabel &&
      relayDeviceId(plan.windowLabel) !== relayDeviceId(windowLabel);
    if (isRemoteOther) {
      toast(`${space.name} is shown on another device`, {
        description: 'Use “Bring back to this window” to show it here.',
      });
      return;
    }
    if (!isSpaceWindow(plan.windowLabel)) {
      onAskMove();
      return;
    }
    try {
      await commands.openSpaceWindow(space.id);
    } catch (e) {
      toast.error(`Could not show ${space.name}'s window`, {
        description: String((e as Error)?.message ?? e),
      });
    }
    return;
  }
  const fallbackSpaceId = pickFallbackSpace(spaces, space.id, windowLabel);
  if (!canOpenInWindow({ fallbackSpaceId })) {
    toast(`${space.name} is this window's only space`, {
      description: "Create another space first: this window needs one to show.",
    });
    return;
  }
  const toastId = `space-transfer-${space.id}`;
  onBegin();
  toast(`Opening ${space.name} in a new window…`, { id: toastId, description: undefined });
  const wasActive = activeId === space.id;
  try {
    const stamp = renderedWorkspaceStamp();
    if (!stamp) throw new Error("workspace stamp is not available yet");
    await commands.workspaceSetSpaceView(space.id, plan.to, stamp);
    await commands.openSpaceWindow(space.id);
    toast.success(`${space.name} opened in its own window`, { id: toastId, description: undefined });
    if (wasActive && fallbackSpaceId) {
      await workspaceAction({ kind: "switchSpace", spaceId: fallbackSpaceId });
    }
  } catch (e) {
    try {
      const stamp = renderedWorkspaceStamp();
      if (stamp) await commands.workspaceSetSpaceView(space.id, windowLabel, stamp);
    } catch {
      // best effort
    }
    toast.error("Could not open the space in a new window", {
      id: toastId,
      description: String((e as Error)?.message ?? e),
    });
  } finally {
    onEnd();
  }
}
