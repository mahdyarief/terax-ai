import { afterEach, describe, expect, it, vi } from "vitest";
import { isCoarsePointer } from "./coarsePointer";

describe("isCoarsePointer", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("is false where matchMedia does not exist", () => {
    vi.stubGlobal("window", undefined);
    expect(isCoarsePointer()).toBe(false);
  });

  it("follows the pointer media query", () => {
    vi.stubGlobal("window", {
      matchMedia: () => ({ matches: true }),
    });
    expect(isCoarsePointer()).toBe(true);
  });
});
