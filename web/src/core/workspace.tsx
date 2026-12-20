import type {
  SpaceView_Serialize,
  WorkspaceView_Serialize,
} from "@/core/commands";
import { useTopic } from "@/core/state";
import { setRenderedWorkspaceStamp } from "@/core/commands";
import { keyedTopic } from "@/core/keyedTopic";
import { isRemoteWorkspace } from "@/core/remoteWorkspace";
import { createEffect, createMemo } from "solid-js";

export function workspaceTopics(enabled: boolean, own?: string | null) {
  const workspace: { value?: WorkspaceView_Serialize } = enabled
    ? (useTopic("workspace") as { value?: WorkspaceView_Serialize })
    : {};
  const activeId = createMemo(() => own ?? workspace.value?.activeId);
  const projected = createMemo(() => {
    const view = workspace.value;
    if (!view || isRemoteWorkspace()) return view;
    const spaces = own ? view.spaces.filter((s) => s.id === own) : view.spaces;
    if (!own && !spaces.some((s) => s.view && s.view !== "main")) return view;
    const hosted = new Set(
      spaces
        .filter((s) => own || !s.view || s.view === "main")
        .map((s) => s.id),
    );
    return {
      ...view,
      spaces,
      activeId: own ?? view.activeId,
      openEditors: view.openEditors?.filter((e) => hosted.has(e.spaceId)),
      panes: view.panes?.filter((p) => hosted.has(p.pane.spaceId)),
    };
  });
  const space = keyedTopic<{ value?: SpaceView_Serialize }>(
    () => (enabled ? activeId() : undefined),
    (id) => useTopic(`space:${id}`) as { value?: SpaceView_Serialize },
  );
  const activeDiff = createMemo(() => {
    if (isRemoteWorkspace()) return undefined;
    const view = space()?.value;
    const tab = view?.tabs.find((tab) => tab.id === view.activeTabId);
    return tab?.kind === "ai-diff" ? tab.id : undefined;
  });
  createEffect(
    () => {
      const stamp = (workspace.value as { stamp?: unknown } | undefined)?.stamp;
      return stamp && typeof stamp === "object" ? (stamp as never) : null;
    },
    (stamp) => setRenderedWorkspaceStamp(stamp),
  );
  createEffect(
    () => {
      const id = activeDiff();
      if (id !== undefined) useTopic(`workspace-diff:${id}`);
    },
    () => {},
  );
  const stamp = createMemo(
    () => (workspace.value as { stamp?: never } | undefined)?.stamp,
  );
  const projection = createMemo(() => {
    const view = workspace.value as
      | { stamp?: never; panes?: never[] }
      | undefined;
    return view?.stamp ? { stamp: view.stamp, panes: view.panes ?? [] } : null;
  });
  return {
    workspace: projected,
    space: () => space()?.value,
    stamp,
    projection,
  };
}
