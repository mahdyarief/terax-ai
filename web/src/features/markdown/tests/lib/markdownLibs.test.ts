import { describe, expect, it } from "vitest";
import { splitFrontmatter } from "@/features/markdown/lib/frontmatter";
import { escapeLooseDollars, mathSyntaxOf } from "@/features/markdown/lib/math";
import { buildAnchors, lineForOffset, offsetForLine } from "@/features/markdown/lib/sourceMap";
import { findMatches, stepMatch } from "@/features/markdown/lib/findInPreview";
import { exportFileName, nextFreeName } from "@/features/markdown/lib/tableExport";
import { collectHeadingLines } from "@/features/markdown/lib/splitDocument";
import type { HastNode } from "@/features/markdown/lib/assetPath";

describe("frontmatter", () => {
  it("splits a simple header and reports the offset", () => {
    const split = splitFrontmatter("---\ntitle: Hi\n---\n# Hello\n");
    expect(split.frontmatter?.fields).toEqual([["title", "Hi"]]);
    expect(split.body).toBe("# Hello\n");
    expect(split.lineOffset).toBe(3);
  });
  it("leaves documents without a fence alone", () => {
    expect(splitFrontmatter("# Hi\n").frontmatter).toBeNull();
  });
});

describe("math detection", () => {
  it("keeps currency prose out of math", () => {
    expect(mathSyntaxOf("$5 and $10 total")).toBeNull();
    expect(escapeLooseDollars("$5 and $10")).toContain("\\$5");
  });
  it("detects TeX in single dollars", () => {
    expect(mathSyntaxOf("see $x^2$ here")?.singleDollar).toBe(true);
  });
});

describe("sourceMap", () => {
  it("interpolates between heading anchors", () => {
    const anchors = buildAnchors([{ line: 10, offset: 100 }], 20, 300);
    expect(offsetForLine(anchors, 1)).toBe(0);
    expect(offsetForLine(anchors, 21)).toBe(300);
    expect(lineForOffset(anchors, 0)).toBe(1);
  });
});

describe("findInPreview", () => {
  it("finds per-node matches and steps with wraparound", () => {
    const matches = findMatches(["Hello world", "world again"], "world");
    expect(matches).toHaveLength(2);
    expect(stepMatch(0, 2, -1)).toBe(1);
    expect(stepMatch(-1, 2, 1)).toBe(0);
  });
});

describe("tableExport names", () => {
  it("derives a per-table file name and never overwrites", () => {
    expect(exportFileName("/docs/a.md", 2, "csv")).toBe("a-table-2.csv");
    const taken = new Set(["a-table-1.csv"]);
    expect(nextFreeName("a-table-1", "csv", (n) => taken.has(n))).toBe("a-table-1 (2).csv");
  });
});

describe("splitDocument headings", () => {
  it("maps rendered headings to source lines by fallback scan", () => {
    const tree: HastNode = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "h1",
          children: [{ type: "text", value: "Hello" }],
        } as HastNode,
      ],
    };
    const headings = collectHeadingLines(tree, "# Hello\ntext\n");
    expect(headings).toEqual([{ level: 1, text: "Hello", line: 1 }]);
  });
});
