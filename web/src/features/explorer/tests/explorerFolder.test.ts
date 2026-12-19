import { describe, expect, it } from "vitest";
import { focusedFolder } from "../lib/explorerFolder";

const dirs = new Set(["/home/dy/code", "/home/dy/code/app"]);
const isDir = (path: string) => dirs.has(path);

describe("focusedFolder", () => {
  it("is the one selected folder", () => {
    expect(focusedFolder("/home/dy/code", new Set(["/home/dy/code/app"]), isDir)).toBe(
      "/home/dy/code/app",
    );
  });

  it("is the open folder when a file, several entries or nothing is selected", () => {
    const root = "/home/dy/code";
    expect(focusedFolder(root, new Set(["/home/dy/code/a.txt"]), isDir)).toBe(root);
    expect(focusedFolder(root, new Set(["/home/dy/code/app", "/home/dy/code/b"]), isDir)).toBe(root);
    expect(focusedFolder(root, new Set(), isDir)).toBe(root);
  });

  it("is nothing without an open folder", () => {
    expect(focusedFolder(null, new Set(["/x"]), () => true)).toBeNull();
  });
});
