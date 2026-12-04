import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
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
  view: "main",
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

  it("changes this window's copy of the registry at once", async () => {
    await useSpaces.getState().assignSpaceToWindow("a", "space-a");
    expect(useSpaces.getState().spaces[0].view).toBe("space-a");
  });
});
