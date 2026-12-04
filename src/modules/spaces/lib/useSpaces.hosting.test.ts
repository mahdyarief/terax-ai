import { describe, expect, it } from "vitest";
import { selectHostedSpaces } from "./useSpaces";

describe("selectHostedSpaces", () => {
  it("filters spaces hosted by the given window", () => {
    const spaces = [
      { id: "a", view: "main" },
      { id: "b", view: "space-b" },
    ] as any;
    expect(selectHostedSpaces(spaces, "main").map((s) => s.id)).toEqual(["a"]);
  });

  it("treats missing view as main", () => {
    const spaces = [{ id: "c" }, { id: "d", view: "space-d" }] as any;
    expect(selectHostedSpaces(spaces, "main").map((s) => s.id)).toEqual(["c"]);
  });
});
