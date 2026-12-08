import { describe, expect, it } from "vitest";
import {
  canOpenInWindow,
  isSpaceWindow,
  ownSpaceShownElsewhere,
  planLastShellExit,
  pickFallbackSpace,
  planOpenInWindow,
  relayDeviceId,
  spaceIdFromWindowLabel,
  spaceWindowLabel,
  visibleSpacesForWindow,
} from "./windows";

describe("relayDeviceId", () => {
  it("reads the device from a browser tab's label, with or without a tab", () => {
    expect(relayDeviceId("remote-e43a21f3952740c9-0a1b2c3d")).toBe(
      "e43a21f3952740c9",
    );
    expect(relayDeviceId("remote-e43a21f3952740c9")).toBe("e43a21f3952740c9");
  });

  it("is null for other windows", () => {
    expect(relayDeviceId("main")).toBeNull();
    expect(relayDeviceId("space-abc")).toBeNull();
    expect(relayDeviceId("remote-")).toBeNull();
  });
});

describe("space window labels", () => {
  it("round-trips a space id through its window label", () => {
    const label = spaceWindowLabel("sp-42");
    expect(label).toBe("space-sp-42");
    expect(spaceIdFromWindowLabel(label)).toBe("sp-42");
  });

  it("returns null for the main window and malformed labels", () => {
    expect(spaceIdFromWindowLabel("main")).toBeNull();
    expect(spaceIdFromWindowLabel("space-")).toBeNull();
    expect(spaceIdFromWindowLabel("other")).toBeNull();
  });
});

describe("visibleSpacesForWindow", () => {
  const spaces = [
    { id: "a", view: "main" },
    { id: "b", view: "space-b" },
    { id: "c", view: "main" },
  ];

  it("lists every space in main", () => {
    expect(visibleSpacesForWindow(spaces, "main").map((s) => s.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("lists only its own space in a space window", () => {
    expect(visibleSpacesForWindow(spaces, "space-b").map((s) => s.id)).toEqual([
      "b",
    ]);
    expect(isSpaceWindow("space-b")).toBe(true);
    expect(isSpaceWindow("main")).toBe(false);
  });

  it("picks another space hosted by the same window as the fallback", () => {
    expect(pickFallbackSpace(spaces, "a", "main")).toBe("c");
    expect(pickFallbackSpace(spaces, "b", "space-b")).toBeNull();
  });
});

describe("planOpenInWindow", () => {
  it("creates a target label from the shared helper", () => {
    const plan = planOpenInWindow({ spaceId: "sp-42", view: "main" }, "main");
    expect(plan).toMatchObject({ kind: "open", to: "space-sp-42" });
  });
});

describe("a space window's own space", () => {
  const spaces = [
    { id: "a", view: "space-a" },
    { id: "b", view: "main" },
  ];

  it("a_space_window_whose_space_shows_elsewhere_has_nothing_to_show", () => {
    expect(ownSpaceShownElsewhere("space-b", spaces)).toBe(true);
    // Deleted, or never there.
    expect(ownSpaceShownElsewhere("space-z", spaces)).toBe(true);
  });

  it("a_space_window_brought_back_and_reopened_before_it_closed_stays", () => {
    expect(ownSpaceShownElsewhere("space-a", spaces)).toBe(false);
    // Only space windows exist for one space.
    expect(ownSpaceShownElsewhere("main", spaces)).toBe(false);
    expect(ownSpaceShownElsewhere("remote-x", spaces)).toBe(false);
  });
});

describe("opening a space in its own window", () => {
  it("main_never_gives_away_its_only_space", () => {
    expect(canOpenInWindow({ fallbackSpaceId: null })).toBe(false);
    expect(canOpenInWindow({ fallbackSpaceId: "b" })).toBe(true);
  });
});

describe("the last shell of a window exits", () => {
  it("a_space_window_closes_the_tab_in_the_store_before_it_closes", () => {
    expect(planLastShellExit("space-a")).toBe("close-tab-then-window");
  });

  it("main_just_closes", () => {
    expect(planLastShellExit("main")).toBe("close-window");
  });
});
