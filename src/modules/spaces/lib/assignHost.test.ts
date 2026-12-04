import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { emit } from "@tauri-apps/api/event";
import { HOST_CHANGED_REASONS, SPACE_HOST_CHANGED_EVENT } from "./crossWindowSync";
import type { SpaceMeta } from "./store";
import { useSpaces } from "./useSpaces";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@tauri-apps/api/event", () => ({
  emit: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/modules/settings/preferences", () => ({
  usePreferencesStore: {
    getState: () => ({ defaultWorkspaceEnv: { kind: "local" } }),
  },
}));

vi.mock("@/modules/workspace", () => ({
  parseWorkspaceScopeKey: vi.fn(() => ({ kind: "local" })),
}));

vi.mock("./store", () => ({
  deleteSpaceData: vi.fn().mockResolvedValue(undefined),
  newSpaceId: vi.fn(() => "new-id"),
  saveActiveId: vi.fn().mockResolvedValue(undefined),
  saveActiveIdForWindow: vi.fn().mockResolvedValue(undefined),
  saveSpacesList: vi.fn().mockResolvedValue(undefined),
}));

const space: SpaceMeta = {
  id: "a",
  name: "A",
  root: null,
  env: { kind: "local" },
  hostWindowLabel: "main",
  createdAt: 1,
  updatedAt: 1,
};

describe("assignSpaceToWindow", () => {
  it("moves the view through the store, the only writer of where a space shows", async () => {
    useSpaces.setState({ spaces: [space] } as never);
    await useSpaces.getState().assignSpaceToWindow("a", "space-a");
    expect(invoke).toHaveBeenCalledWith("spaces_set_view", {
      spaceId: "a",
      label: "space-a",
    });
  });

  beforeEach(() => {
    vi.clearAllMocks();
    useSpaces.setState({
      spaces: [{ ...space }],
      activeId: "a",
      windowLabel: "main",
      hydrated: true,
    });
  });

  it("broadcasts the new host so other windows can update their registry", async () => {
    await useSpaces.getState().assignSpaceToWindow("a", "space-a");

    expect(useSpaces.getState().spaces[0].hostWindowLabel).toBe("space-a");
    expect(emit).toHaveBeenCalledWith(
      SPACE_HOST_CHANGED_EVENT,
      expect.objectContaining({
        spaceId: "a",
        hostWindowLabel: "space-a",
      }),
    );
  });

  it("forgets where a space should return once it is back there", async () => {
    // Main writes the whole registry from its own copy after a handoff. If it
    // kept returnTo, it would overwrite the browser clearing it on arrival.
    useSpaces.setState({
      spaces: [{ ...space, returnTo: "remote-dev" }],
    });
    await useSpaces.getState().assignSpaceToWindow("a", "remote-dev");
    expect(useSpaces.getState().spaces[0].returnTo).toBeUndefined();
  });

  it("keeps returnTo while the space goes somewhere else", async () => {
    useSpaces.setState({
      spaces: [{ ...space, returnTo: "remote-dev" }],
    });
    await useSpaces.getState().assignSpaceToWindow("a", "main");
    expect(useSpaces.getState().spaces[0].returnTo).toBe("remote-dev");
  });

  it("marks a live move as a handoff so receivers never restore from disk", async () => {
    await useSpaces.getState().assignSpaceToWindow("a", "space-a");

    expect(emit).toHaveBeenCalledWith(
      SPACE_HOST_CHANGED_EVENT,
      expect.objectContaining({ reason: HOST_CHANGED_REASONS.handoff }),
    );
  });

  it("forwards the window-closed reason from the Destroyed hook", async () => {
    await useSpaces.getState().assignSpaceToWindow(
      "a",
      "main",
      HOST_CHANGED_REASONS.windowClosed,
    );

    expect(emit).toHaveBeenCalledWith(
      SPACE_HOST_CHANGED_EVENT,
      expect.objectContaining({
        hostWindowLabel: "main",
        reason: HOST_CHANGED_REASONS.windowClosed,
      }),
    );
  });
});
