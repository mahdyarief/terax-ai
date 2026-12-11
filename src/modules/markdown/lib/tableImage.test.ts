import { describe, expect, it } from "vitest";
import { layoutTable, wrapText, type MeasureText } from "./tableImage";

// One CSS pixel per character, plus a little for bold: predictable widths.
const measure: MeasureText = (text, bold) => text.length * (bold ? 2 : 1);

describe("wrapText", () => {
  it("breaks on spaces to fit the width", () => {
    expect(wrapText("one two three", 7, (line) => line.length)).toEqual([
      "one two",
      "three",
    ]);
  });

  it("keeps a long single word whole", () => {
    expect(wrapText("abcdefghij", 4, (line) => line.length)).toEqual([
      "abcdefghij",
    ]);
  });

  it("keeps blank paragraphs as blank lines", () => {
    expect(wrapText("a\n\nb", 10, (line) => line.length)).toEqual([
      "a",
      "",
      "b",
    ]);
  });
});

describe("layoutTable", () => {
  it("sizes columns to the widest cell and stacks rows", () => {
    const layout = layoutTable(
      {
        headers: ["Name", "Note"],
        rows: [
          ["Al", "hi there"],
          ["Bo", "yo"],
        ],
      },
      measure,
    );
    // Header "Note" bold is 8px but body "hi there" is 8px too; Name column
    // takes "Name" bold (8px) over "Al"/"Bo" (2px), plus 12px padding a side.
    expect(layout.columnWidths).toEqual([8 + 24, 8 + 24]);
    expect(layout.width).toBe(64);
    // Three rows (header + 2), one line each: (18 + 12) px per row.
    expect(layout.height).toBe(90);
    expect(layout.cells).toHaveLength(6);
    expect(layout.cells[0]).toMatchObject({ header: true, x: 0, y: 0 });
    expect(layout.cells[2]).toMatchObject({ header: false, y: 30 });
  });

  it("caps a column and wraps the text inside the cap", () => {
    const layout = layoutTable(
      { headers: ["H"], rows: [["aaaa bbbb cccc dddd"]] },
      (text) => text.length,
      { maxColumnWidth: 9 },
    );
    expect(layout.columnWidths).toEqual([9 + 24]);
    const body = layout.cells[1];
    expect(body.lines).toEqual(["aaaa bbbb", "cccc dddd"]);
    expect(body.height).toBe(2 * 18 + 12);
    expect(layout.height).toBe(30 + 48);
  });

  it("carries alignment through and defaults unknown columns to left", () => {
    const layout = layoutTable(
      { headers: ["A", "B", "C"], rows: [], aligns: ["right", "center"] },
      measure,
    );
    expect(layout.cells.map((cell) => cell.align)).toEqual([
      "right",
      "center",
      "left",
    ]);
  });

  it("handles a table with no rows and missing cells", () => {
    const layout = layoutTable({ headers: ["Only"], rows: [[""]] }, measure);
    expect(layout.cells).toHaveLength(2);
    expect(layout.cells[1].lines).toEqual([""]);
  });
});
