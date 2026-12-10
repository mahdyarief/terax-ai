import { describe, expect, it } from "vitest";
import {
  followCursorScrollLeft,
  parseStoredZoom,
  READING_SCALE_FLOOR,
  fittedScale,
  gridCssSize,
  readingScale,
  resizeToSend,
  scrollbackStep,
  viewportCanScroll,
} from "./view";

describe("readingScale", () => {
  it("never shrinks a wide grid below the floor", () => {
    // A 200-column desktop shell (~1560 px) on a 390 px phone.
    expect(readingScale(390, 1560, 1)).toBe(READING_SCALE_FLOOR);
    expect(13 * readingScale(390, 1560, 1)).toBeCloseTo(11);
  });

  it("fits a grid that is only a little wider, and never enlarges one", () => {
    expect(readingScale(900, 1000, 1)).toBe(0.9);
    expect(readingScale(1200, 600, 1)).toBe(1);
  });

  it("applies the user's zoom on top", () => {
    expect(readingScale(1200, 600, 2)).toBe(2);
    expect(readingScale(390, 1560, 0.5)).toBe(READING_SCALE_FLOOR * 0.5);
    expect(readingScale(0, 0, 1.5)).toBe(1.5);
  });
});

describe("fittedScale", () => {
  it("draws a grid that fits at its own size", () => {
    expect(
      fittedScale({ width: 400, height: 800 }, { width: 392, height: 780 }),
    ).toBe(1);
  });

  it("shrinks a grid another view sized larger so it stays whole", () => {
    expect(
      fittedScale({ width: 400, height: 800 }, { width: 800, height: 600 }),
    ).toBe(0.5);
    expect(
      fittedScale({ width: 400, height: 300 }, { width: 400, height: 600 }),
    ).toBe(0.5);
  });

  it("does nothing before either size is known", () => {
    expect(
      fittedScale({ width: 0, height: 0 }, { width: 800, height: 600 }),
    ).toBe(1);
    expect(
      fittedScale({ width: 400, height: 800 }, { width: 0, height: 0 }),
    ).toBe(1);
  });
});

describe("followCursorScrollLeft", () => {
  const view = { scrollLeft: 0, clientWidth: 400, scrollWidth: 1600 };

  it("stays put while the cursor is on screen", () => {
    expect(
      followCursorScrollLeft({ left: 100, right: 108 }, view, true),
    ).toBeNull();
  });

  it("scrolls to centre a cursor that moved off screen", () => {
    expect(followCursorScrollLeft({ left: 900, right: 908 }, view, true)).toBe(
      700,
    );
    expect(
      followCursorScrollLeft(
        { left: 10, right: 18 },
        { ...view, scrollLeft: 800 },
        true,
      ),
    ).toBe(0);
    expect(
      followCursorScrollLeft({ left: 1590, right: 1598 }, view, true),
    ).toBe(1200);
  });

  it("leaves a user who scrolled away alone, and a grid that fits", () => {
    expect(
      followCursorScrollLeft({ left: 900, right: 908 }, view, false),
    ).toBeNull();
    expect(
      followCursorScrollLeft(
        { left: 900, right: 908 },
        { scrollLeft: 0, clientWidth: 400, scrollWidth: 400 },
        true,
      ),
    ).toBeNull();
  });
});

describe("resizeToSend", () => {
  const fit = { cols: 45, rows: 30 };

  it("sends a new size once", () => {
    expect(resizeToSend(fit, null, { cols: 200, rows: 50 })).toEqual(fit);
    expect(resizeToSend(fit, fit, { cols: 200, rows: 50 })).toBeNull();
  });

  it("sends nothing on a reload when the shell already has the size", () => {
    expect(resizeToSend(fit, null, { cols: 45, rows: 30 })).toBeNull();
  });

  it("sends each real change, e.g. a rotation and back", () => {
    const wide = { cols: 105, rows: 12 };
    const sent: unknown[] = [];
    let last: { cols: number; rows: number } | null = null;
    for (const next of [fit, fit, wide, wide, fit]) {
      const size = resizeToSend(next, last, { cols: 200, rows: 50 });
      if (size) {
        sent.push(size);
        last = size;
      }
    }
    expect(sent).toEqual([fit, wide, fit]);
  });

  it("sends nothing without a fit", () => {
    expect(resizeToSend(null, null, null)).toBeNull();
  });
});

describe("parseStoredZoom", () => {
  it("reads a saved zoom, clamped", () => {
    expect(parseStoredZoom("1.5")).toBe(1.5);
    expect(parseStoredZoom("9")).toBe(4);
    expect(parseStoredZoom("0.01")).toBe(0.25);
  });

  it("falls back to 1", () => {
    for (const raw of [null, "", "abc", "-1", "0", "NaN", "Infinity"]) {
      expect(parseStoredZoom(raw)).toBe(1);
    }
  });
});

describe("swipe scrollback", () => {
  it("turns pixels into whole lines and keeps the rest", () => {
    expect(scrollbackStep(35, 10)).toEqual({ lines: 3, rest: 5 });
    expect(scrollbackStep(-25, 10)).toEqual({ lines: -2, rest: -5 });
    expect(scrollbackStep(9, 10)).toEqual({ lines: 0, rest: 9 });
    expect(scrollbackStep(50, 0)).toEqual({ lines: 0, rest: 0 });
  });

  it("lets the zoomed drawing move before the scrollback", () => {
    const el = { scrollTop: 0, clientHeight: 100, scrollHeight: 300 };
    expect(viewportCanScroll(10, el)).toBe(true);
    expect(viewportCanScroll(-10, el)).toBe(false);
    expect(
      viewportCanScroll(10, { scrollTop: 200, clientHeight: 100, scrollHeight: 300 }),
    ).toBe(false);
  });
});

describe("gridCssSize", () => {
  it("is the grid, not the canvas the renderer rounds up around it", () => {
    // 48 x 47 cells of 16 x 34 device px at 2x: 384 x 799, where the
    // canvas would be 384 x 832.
    expect(
      gridCssSize(48, 47, {
        deviceCellWidth: 16,
        deviceCellHeight: 34,
        scale: 2,
      }),
    ).toEqual({ width: 384, height: 799 });
  });
});
