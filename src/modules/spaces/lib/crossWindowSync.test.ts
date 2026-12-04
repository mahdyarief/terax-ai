import { describe, expect, it } from "vitest";
import { reclaimHost } from "./crossWindowSync";

describe("reclaimHost", () => {
  it("returns the current host when main wants the space back", () => {
    expect(reclaimHost({ view: "space-a" }, "main")).toBe("space-a");
  });

  it("returns null for a space already hosted by main", () => {
    expect(reclaimHost({ view: "main" }, "main")).toBeNull();
    expect(reclaimHost({}, "main")).toBeNull();
  });

  it("lets a browser session take a space from main", () => {
    expect(reclaimHost({ view: "main" }, "remote-a1")).toBe("main");
    expect(reclaimHost({}, "remote-a1")).toBe("main");
    expect(reclaimHost({ view: "remote-a1" }, "remote-a1")).toBeNull();
  });

  it("is unavailable from space windows", () => {
    expect(reclaimHost({ view: "space-b" }, "space-a")).toBeNull();
  });

  it("returns null for an unknown space", () => {
    expect(reclaimHost(undefined, "main")).toBeNull();
  });
});
