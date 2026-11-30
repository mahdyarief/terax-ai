import { describe, expect, it } from "vitest";
import type { Tab } from "./useTabs";
import { BOOT_PLACEHOLDER_TAB_ID, withoutBootPlaceholder } from "./useTabs";

const terminal = (id: number, cold: boolean): Tab =>
  ({
    id,
    kind: "terminal",
    spaceId: "default",
    cold,
    title: "shell",
    paneTree: { kind: "leaf", id: id + 1 },
    activeLeafId: id + 1,
  }) as Tab;

describe("withoutBootPlaceholder", () => {
  it("drops the cold tab a window starts with", () => {
    expect(withoutBootPlaceholder([terminal(BOOT_PLACEHOLDER_TAB_ID, true)])).toEqual([]);
  });

  it("keeps the starting tab once it has a shell, and every other tab", () => {
    const warm = [terminal(BOOT_PLACEHOLDER_TAB_ID, false)];
    expect(withoutBootPlaceholder(warm)).toBe(warm);
    const others = [terminal(3, true), terminal(5, false)];
    expect(withoutBootPlaceholder(others)).toBe(others);
  });
});
