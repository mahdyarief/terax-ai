import { describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import {
  deleteSpaceData,
  getActiveSpaceIdForWindow,
  loadAll,
  migrateSpaceMeta,
  saveActiveId,
  saveActiveIdForWindow,
  type SpaceMeta,
  saveSpacesList,
} from "./store";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const invokeMock = vi.mocked(invoke);

describe("migrateSpaceMeta", () => {
  it("defaults missing view to main", () => {
    const migrated = migrateSpaceMeta({
      id: "default",
      name: "Default",
      root: null,
      env: "host",
      createdAt: 1,
      updatedAt: 1,
    } as any);
    expect(migrated.view).toBe("main");
  });

  it("preserves explicit view", () => {
    const migrated = migrateSpaceMeta({
      id: "s1",
      name: "Space 1",
      root: null,
      env: "host",
      createdAt: 1,
      updatedAt: 1,
      view: "space-s1",
    } as any);
    expect(migrated.view).toBe("space-s1");
  });

  it("reads a file written before view, which names the window hostWindowLabel", () => {
    const migrated = migrateSpaceMeta({
      id: "s1",
      name: "Space 1",
      root: null,
      env: "host",
      createdAt: 1,
      updatedAt: 1,
      hostWindowLabel: "space-s1",
    } as unknown as SpaceMeta);
    expect(migrated.view).toBe("space-s1");
    expect(migrated).not.toHaveProperty("hostWindowLabel");
  });
});

describe("getActiveSpaceIdForWindow", () => {
  it("reads active space per window with fallback", () => {
    const map = { main: "default", "space-a": "a" };
    expect(getActiveSpaceIdForWindow(map, "space-a")).toBe("a");
    expect(getActiveSpaceIdForWindow(map, "space-missing")).toBeNull();
    expect(getActiveSpaceIdForWindow(null, "main")).toBeNull();
  });
});

describe("the spaces store is the Rust one", () => {
  it("loads the file through spaces_load and maps its states", async () => {
    invokeMock.mockResolvedValueOnce({
      spaces: [
        {
          id: "s1",
          name: "One",
          root: "/tmp/one",
          env: "host",
          createdAt: 1,
          updatedAt: 2,
        },
      ],
      activeId: "s1",
      activeIdByWindow: { main: "s1" },
      states: { s1: { tabs: [], activeTabIndex: 0 } },
    });
    const loaded = await loadAll();
    expect(invokeMock).toHaveBeenCalledWith("spaces_load");
    expect(loaded.spaces[0].view).toBe("main");
    expect(loaded.activeId).toBe("s1");
    expect(loaded.states.get("s1")?.activeTabIndex).toBe(0);
  });

  it("writes through the store's commands, not the file", async () => {
    invokeMock.mockResolvedValue(undefined);
    await saveSpacesList([]);
    expect(invokeMock).toHaveBeenLastCalledWith("spaces_save_meta", {
      spaces: [],
    });
    await deleteSpaceData("s1");
    expect(invokeMock).toHaveBeenLastCalledWith("spaces_delete_tabs", {
      spaceId: "s1",
    });
    await saveActiveId("s1");
    expect(invokeMock).toHaveBeenLastCalledWith("spaces_save_active", {
      id: "s1",
    });
    await saveActiveIdForWindow("main", "s1");
    expect(invokeMock).toHaveBeenLastCalledWith("spaces_save_active", {
      window: "main",
      id: "s1",
    });
  });
});
