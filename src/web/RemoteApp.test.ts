import { SPACE_COLORS } from "@/modules/spaces/lib/spaceColor";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  attentionCount,
  filterGroups,
  groupAccent,
  groupBySpace,
  needsCloseConfirm,
  newlyWaiting,
  pickCurrent,
  shortCwd,
  TabRow,
  tabKey,
} from "./RemoteApp";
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

describe("groupAccent", () => {
  it("uses the space's own colour, else a stable one from its key", () => {
    const [colored] = groupBySpace([tab({ spaceId: "a", spaceColor: 3 })]);
    expect(colored?.color).toBe(3);
    expect(groupAccent(colored!)).toBe(SPACE_COLORS[3]);
    const fallback = groupAccent({ key: "b" });
    expect(SPACE_COLORS).toContain(fallback);
    expect(groupAccent({ key: "b" })).toBe(fallback);
  });
});

describe("shortCwd", () => {
  it("keeps the last two folders", () => {
    expect(shortCwd("/home/dy/code/terax-ai")).toBe("…/code/terax-ai");
    expect(shortCwd("/home")).toBe("/home");
    expect(shortCwd(undefined)).toBeNull();
  });
});

describe("needsCloseConfirm", () => {
  it("asks only when an agent is working or waiting", () => {
    expect(needsCloseConfirm(tab({ agent: { kind: "claude", state: "working" } }))).toBe(true);
    expect(needsCloseConfirm(tab({ agent: { kind: "claude", state: "attention" } }))).toBe(true);
    expect(needsCloseConfirm(tab({ agent: { kind: "claude", state: "idle" } }))).toBe(false);
    expect(needsCloseConfirm(tab({ agent: { kind: "claude", state: "finished" } }))).toBe(false);
    expect(needsCloseConfirm(tab({ agent: null }))).toBe(false);
  });
});

describe("TabRow", () => {
  const row = (over: Partial<RemoteTab>, confirming: boolean) =>
    renderToStaticMarkup(
      createElement(TabRow, {
        tab: tab(over),
        active: false,
        confirming,
        onSelect: () => {},
        onAskClose: () => {},
        onClose: () => {},
        onCancel: () => {},
      }),
    );

  it("shows both answers while a busy row is confirming", () => {
    const markup = row(
      { agent: { kind: "claude", state: "working" } },
      true,
    );
    expect(markup).toContain("Close?");
    expect(markup).toContain(">Close<");
    expect(markup).toContain(">Cancel<");
  });

  it("keeps the plain × until asked", () => {
    const markup = row({}, false);
    expect(markup).not.toContain("Close?");
    expect(markup).toContain("×");
  });
});

describe("tabKey and pickCurrent", () => {
  const web = tab({ window: "main", id: 5, spaceId: "sp", spaceName: "web" });
  const moved = tab({
    window: "remote-x",
    id: 5,
    spaceId: "sp",
    spaceName: "web",
  });

  it("keeps the selected tab when only its window changed", () => {
    expect(tabKey(web)).toBe("sp:5");
    expect(tabKey(tab({ window: "main", id: 5 }))).toBe("main:5");
    expect(pickCurrent([moved], "sp:5")).toBe(moved);
  });

  it("falls back inside the same space when the id changed too", () => {
    const renamed = tab({ window: "remote-x", id: 9, spaceId: "sp" });
    expect(pickCurrent([renamed], "sp:5")).toBe(renamed);
  });

  it("falls back to the first tab, or null for none", () => {
    const first = tab({ id: 1, spaceId: "a" });
    const second = tab({ id: 2, spaceId: "b" });
    expect(pickCurrent([first, second], "sp:5")).toBe(first);
    expect(pickCurrent([], "sp:5")).toBeNull();
    expect(pickCurrent([first], null)).toBe(first);
  });
});

describe("attention", () => {
  it("counts waiting agents and puts their group first", () => {
    const groups = groupBySpace([
      tab({ id: 1, spaceId: "a", spaceName: "web" }),
      tab({
        id: 2,
        spaceId: "b",
        spaceName: "api",
        agent: { kind: "claude", state: "attention" },
      }),
    ]);
    expect(groups.map((group) => group.label)).toEqual(["api", "web"]);
    expect(attentionCount(groups[0]?.tabs ?? [])).toBe(1);
    expect(attentionCount(groups[1]?.tabs ?? [])).toBe(0);
  });

  it("notifies once per transition, not per snapshot", () => {
    const working = tab({
      id: 1,
      spaceId: "a",
      agent: { kind: "claude", state: "working" },
    });
    const waiting = tab({
      id: 1,
      spaceId: "a",
      agent: { kind: "claude", state: "attention" },
    });
    expect(newlyWaiting([], [waiting])).toHaveLength(1);
    expect(newlyWaiting([working], [waiting])).toHaveLength(1);
    expect(newlyWaiting([waiting], [waiting])).toHaveLength(0);
  });
});

describe("filterGroups", () => {
  const groups = groupBySpace([
    tab({ id: 1, spaceId: "a", spaceName: "web", title: "zsh", cwd: "/home/dy/api" }),
    tab({ id: 2, spaceId: "b", spaceName: "api", title: "server" }),
  ]);

  it("matches title, space and folder, case-insensitively", () => {
    expect(filterGroups(groups, "ZSH").map((group) => group.tabs.map((t) => t.id))).toEqual([[1]]);
    expect(filterGroups(groups, "api").map((group) => group.label)).toEqual(["api", "web"]);
  });

  it("returns every group for an empty query and none for a miss", () => {
    expect(filterGroups(groups, "  ")).toHaveLength(2);
    expect(filterGroups(groups, "nothing here")).toEqual([]);
  });
});
