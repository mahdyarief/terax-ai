import { describe, expect, it } from "vitest";
import {
  DIAGRAM_TOO_LARGE_MESSAGE,
  pngSize,
  PNG_CANVAS_LIMIT_BYTES,
  standaloneSvg,
} from "./mermaidExport";

describe("standaloneSvg", () => {
  it("adds xmlns to an svg that lacks it and keeps everything else", () => {
    const svg = `<svg viewBox="0 0 10 10"><style>.a{fill:red}</style></svg>`;
    expect(standaloneSvg(svg)).toBe(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><style>.a{fill:red}</style></svg>`,
    );
  });

  it("leaves an svg that already has xmlns unchanged", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"></svg>`;
    expect(standaloneSvg(svg)).toBe(svg);
  });

  it("leaves non-svg input unchanged", () => {
    expect(standaloneSvg("plain text")).toBe("plain text");
  });
});

describe("pngSize", () => {
  it("doubles the natural size by default", () => {
    expect(pngSize({ width: 100, height: 50 })).toEqual({
      ok: true,
      width: 200,
      height: 100,
    });
  });

  it("honours an explicit scale", () => {
    expect(pngSize({ width: 10, height: 10 }, 3)).toEqual({
      ok: true,
      width: 30,
      height: 30,
    });
  });

  it("refuses a canvas past the byte limit", () => {
    // 5000 x 5000 at 2x is 10000 x 10000 x 4 bytes, past 64 MiB.
    expect(PNG_CANVAS_LIMIT_BYTES).toBe(64 * 1024 * 1024);
    expect(pngSize({ width: 5000, height: 5000 })).toEqual({
      ok: false,
      reason: "too-large",
    });
    expect(DIAGRAM_TOO_LARGE_MESSAGE).toContain("too large");
  });

  it("refuses a missing or empty size", () => {
    expect(pngSize(null).ok).toBe(false);
    expect(pngSize({ width: 0, height: 10 }).ok).toBe(false);
  });
});
