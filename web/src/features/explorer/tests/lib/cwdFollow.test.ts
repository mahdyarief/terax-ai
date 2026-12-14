import { describe, expect, it } from "vitest";
import { explorerViewRoot, isWithinRoot } from "../../lib/cwdFollow";

describe("cwdFollow (row 90)", () => {
  it("follows cwd inside root", () => {
    expect(isWithinRoot("/repo/sub", "/repo")).toBe(true);
    expect(explorerViewRoot({ cwd: "/repo/sub", root: "/repo" })).toBe("/repo/sub");
  });
  it("rejects prefix-only sibling and outside paths", () => {
    expect(isWithinRoot("/repo2/x", "/repo")).toBe(false);
    expect(isWithinRoot("/other", "/repo")).toBe(false);
    expect(explorerViewRoot({ cwd: "/repo2", root: "/repo" })).toBe("/repo");
  });
  it("ignores missing/stale input and other-workspace cwd", () => {
    expect(explorerViewRoot({ cwd: null, root: "/repo" })).toBe("/repo");
    expect(explorerViewRoot({ cwd: "", root: "/repo" })).toBe("/repo");
    expect(explorerViewRoot({ cwd: "/repo/sub", root: "/repo", sameWorkspace: false })).toBe("/repo");
  });
  it("pinned root wins over cwd follow", () => {
    expect(explorerViewRoot({ cwd: "/repo/sub", root: "/repo", pinned: "/pinned" })).toBe("/pinned");
  });
  it("normalizes slashes and Windows drives", () => {
    expect(isWithinRoot("C:\\Repo\\Sub", "c:/repo")).toBe(true);
    expect(isWithinRoot("/repo/", "/repo")).toBe(true);
  });
});
