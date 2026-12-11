import { describe, expect, it } from "vitest";
import {
  exportFileName,
  nextFreeName,
  splitDir,
} from "./tableExport";

describe("exportFileName", () => {
  it("names the file after the document and table position", () => {
    expect(exportFileName("/work/notes.md", 2, "csv")).toBe(
      "notes-table-2.csv",
    );
    expect(exportFileName("C:\\docs\\a.b.md", 1, "png")).toBe("a.b-table-1.png");
    expect(exportFileName("README", 3, "md")).toBe("README-table-3.md");
  });
});

describe("nextFreeName", () => {
  it("returns the plain name when it is free", () => {
    expect(nextFreeName("doc-table-1", "csv", () => false)).toBe(
      "doc-table-1.csv",
    );
  });

  it("adds (2), (3)… past taken names", () => {
    const taken = new Set(["doc-table-1.csv", "doc-table-1 (2).csv"]);
    expect(nextFreeName("doc-table-1", "csv", (n) => taken.has(n))).toBe(
      "doc-table-1 (3).csv",
    );
  });
});

describe("splitDir", () => {
  it("splits both separator styles", () => {
    expect(splitDir("/work/doc.md")).toEqual({
      dir: "/work/",
      name: "doc.md",
    });
    expect(splitDir("C:\\work\\doc.md")).toEqual({
      dir: "C:\\work\\",
      name: "doc.md",
    });
    expect(splitDir("doc.md")).toEqual({ dir: "", name: "doc.md" });
  });
});
