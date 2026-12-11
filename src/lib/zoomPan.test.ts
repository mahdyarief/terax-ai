import { describe, expect, it } from "vitest";
import {
  clampZoom,
  fitScale,
  MAX_ZOOM,
  MIN_ZOOM,
  stepZoom,
  svgNaturalSize,
  wheelZoom,
} from "./zoomPan";

describe("fitScale", () => {
  it("shrinks to the tighter side and never enlarges", () => {
    expect(
      fitScale({ width: 400, height: 300 }, { width: 800, height: 300 }),
    ).toBe(0.5);
    expect(
      fitScale({ width: 400, height: 300 }, { width: 400, height: 600 }),
    ).toBe(0.5);
    expect(
      fitScale({ width: 400, height: 300 }, { width: 40, height: 30 }),
    ).toBe(1);
  });

  it("is 1 until both sizes are known", () => {
    expect(fitScale({ width: 400, height: 300 }, null)).toBe(1);
    expect(fitScale({ width: 0, height: 0 }, { width: 800, height: 600 })).toBe(
      1,
    );
  });
});

describe("stepping and wheel zoom", () => {
  it("doubles in four steps and stays in range", () => {
    let zoom = 1;
    for (let i = 0; i < 4; i++) zoom = stepZoom(zoom, 1);
    expect(zoom).toBeCloseTo(2);
    expect(stepZoom(MAX_ZOOM, 1)).toBe(MAX_ZOOM);
    expect(stepZoom(MIN_ZOOM, -1)).toBe(MIN_ZOOM);
    expect(clampZoom(100)).toBe(MAX_ZOOM);
  });

  it("zooms in on a wheel up and out on a wheel down", () => {
    expect(wheelZoom(1, -100)).toBeGreaterThan(1);
    expect(wheelZoom(1, 100)).toBeLessThan(1);
    expect(wheelZoom(1, 0)).toBe(1);
    // One mouse notch is a step, not a jump to the limit.
    expect(wheelZoom(1, -300)).toBeCloseTo(Math.exp(0.3));
  });
});

describe("svgNaturalSize", () => {
  it("reads Mermaid's viewBox over its percentage width", () => {
    expect(
      svgNaturalSize(
        '<svg id="m" width="100%" viewBox="-8 -8 812.5 400" style="max-width: 812.5px;"><g/></svg>',
      ),
    ).toEqual({ width: 812.5, height: 400 });
  });

  it("falls back to width and height, else gives up", () => {
    expect(svgNaturalSize('<svg width="120px" height="80"></svg>')).toEqual({
      width: 120,
      height: 80,
    });
    expect(svgNaturalSize('<svg width="100%"></svg>')).toBeNull();
    expect(
      svgNaturalSize('<svg stroke-width="2" width="10" height="20"></svg>'),
    ).toEqual({ width: 10, height: 20 });
    expect(svgNaturalSize("<div></div>")).toBeNull();
  });
});
