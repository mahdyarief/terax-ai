import { describe, expect, it } from "vitest";
import { dropTargetDir } from "./dropTarget";
import {
  downloadMenuItem,
  showsUploadItems,
  uploadTargetDir,
} from "./transferMenu";

function element(options: {
  rowPath?: string;
  inExplorer?: boolean;
}): Element {
  const explorer = options.inExplorer
    ? {
        closest: (selector: string) =>
          selector === "[data-explorer-drop]" ? (explorer as unknown) : null,
      }
    : null;
  return {
    closest: (selector: string) => {
      if (selector === "[data-fs-path]" && options.rowPath) {
        return { getAttribute: () => options.rowPath };
      }
      if (selector === "[data-explorer-drop]") return explorer;
      return null;
    },
  } as unknown as Element;
}

const parent = (path: string, root: string) => {
  const at = path.lastIndexOf("/");
  return at <= 0 ? root : path.slice(0, at);
};

describe("dropTargetDir", () => {
  it("targets a folder row", () => {
    const dir = dropTargetDir(
      0,
      0,
      "/repo",
      (path) => path === "/repo/src",
      () => element({ rowPath: "/repo/src" }),
    );
    expect(dir).toBe("/repo/src");
  });

  it("targets a file row's folder", () => {
    const dir = dropTargetDir(
      0,
      0,
      "/repo",
      () => false,
      () => element({ rowPath: "/repo/src/main.ts" }),
    );
    expect(dir).toBe("/repo/src");
  });

  it("targets the root over the empty area", () => {
    const dir = dropTargetDir(
      0,
      0,
      "/repo",
      () => undefined,
      () => element({ inExplorer: true }),
    );
    expect(dir).toBe("/repo");
  });

  it("targets nothing outside the explorer", () => {
    expect(
      dropTargetDir(0, 0, "/repo", () => undefined, () =>
        element({}),
      ),
    ).toBeNull();
    expect(dropTargetDir(0, 0, "/repo", () => undefined, () => null)).toBeNull();
  });
});

describe("transfer menu", () => {
  it("shows upload items only in the browser runtime", () => {
    expect(showsUploadItems(true, null)).toBe(true);
    expect(showsUploadItems(true, { path: "/r/dir", isDir: true })).toBe(true);
    expect(showsUploadItems(true, { path: "/r/a.ts", isDir: false })).toBe(false);
    expect(showsUploadItems(false, null)).toBe(false);
    expect(showsUploadItems(false, { path: "/r/dir", isDir: true })).toBe(false);
  });

  it("offers Download as zip for a folder or a selection, and nothing on the desktop", () => {
    expect(downloadMenuItem(true, { path: "/r/a.ts", isDir: false }, false)).toBe(
      "file",
    );
    expect(downloadMenuItem(true, { path: "/r/dir", isDir: true }, false)).toBe(
      "zip",
    );
    expect(downloadMenuItem(true, { path: "/r/a.ts", isDir: false }, true)).toBe(
      "zip",
    );
    expect(downloadMenuItem(true, null, false)).toBeNull();
    expect(downloadMenuItem(false, { path: "/r/a.ts", isDir: false }, false)).toBeNull();
    expect(downloadMenuItem(false, { path: "/r/dir", isDir: true }, false)).toBeNull();
  });

  it("uploads into the folder, the file's parent, or the root", () => {
    expect(uploadTargetDir("/repo", { path: "/repo/src", isDir: true }, parent)).toBe(
      "/repo/src",
    );
    expect(uploadTargetDir("/repo", { path: "/repo/src/a.ts", isDir: false }, parent)).toBe(
      "/repo/src",
    );
    expect(uploadTargetDir("/repo", null, parent)).toBe("/repo");
    expect(uploadTargetDir(null, null, parent)).toBeNull();
  });
});
