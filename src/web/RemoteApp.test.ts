import { describe, expect, it } from "vitest";
import { groupBySpace, shortCwd } from "./RemoteApp";
import type { RemoteTab } from "./tabs";

const tab = (over: Partial<RemoteTab>): RemoteTab => ({
  window: "main",
  id: 1,
  title: "zsh",
  kind: "terminal",
  ...over,
});

describe("groupBySpace", () => {
  it("groups by space, not workspace, and names each by its space", () => {
    const groups = groupBySpace([
      tab({ id: 1, spaceId: "a", spaceName: "web", workspace: { key: "local", label: "Local" } }),
      tab({ id: 2, spaceId: "b", spaceName: "api", workspace: { key: "local", label: "Local" } }),
      tab({ id: 3, spaceId: "a", spaceName: "web", workspace: { key: "local", label: "Local" } }),
      tab({ window: "remote-x", id: 4, spaceId: "c", workspace: { key: "ssh:box", label: "box" } }),
    ]);
    expect(groups.map((g) => [g.label, g.tabs.map((t) => t.id), g.host])).toEqual([
      ["api", [2], "desktop"],
      ["box", [4], "browser"],
      ["web", [1, 3], "desktop"],
    ]);
    expect(groups[1]?.spaceId).toBe("c");
  });
});

describe("shortCwd", () => {
  it("keeps the last two folders", () => {
    expect(shortCwd("/home/dy/code/terax-ai")).toBe("…/code/terax-ai");
    expect(shortCwd("/home")).toBe("/home");
    expect(shortCwd(undefined)).toBeNull();
  });
});
