import { describe, expect, it } from "vitest";
import {
  createRemoteSpacesPlanner,
  isHomeWindow,
  isRemoteWindowLabel,
  planRemoteSpaces,
} from "./remoteSpaces";
import type { SpaceMeta } from "./store";

function space(id: string, host?: string | null): SpaceMeta {
  return {
    id,
    name: id,
    root: null,
    hostWindowLabel: host ?? undefined,
    createdAt: 0,
    updatedAt: 0,
  } as SpaceMeta;
}

describe("planRemoteSpaces", () => {
  const label = "remote-a1b2";

  it("does nothing when the browser already hosts a space", () => {
    expect(
      planRemoteSpaces({
        spaces: [space("default", "main"), space("mine", label)],
        windowLabel: label,
        headless: true,
        deviceName: "Laptop",
      }),
    ).toEqual({ kind: "none" });
  });

  it("takes over every space of the hidden main window on a headless host", () => {
    expect(
      planRemoteSpaces({
        spaces: [
          space("default", "main"),
          space("legacy", null),
          space("other", "remote-ffff"),
          space("win", "space-win"),
        ],
        windowLabel: label,
        headless: true,
        deviceName: "Laptop",
      }),
    ).toEqual({ kind: "take", spaceIds: ["default", "legacy"] });
  });

  it("makes its own space on a desktop someone is using", () => {
    expect(
      planRemoteSpaces({
        spaces: [space("default", "main")],
        windowLabel: label,
        headless: false,
        deviceName: "Laptop",
      }),
    ).toEqual({ kind: "create", name: "Laptop" });
  });

  it("a_reloaded_page_takes_nothing_back_by_itself", () => {
    // A reload keeps its spaces' views, so there is nothing to reclaim; a
    // space that went to main stays there until someone brings it back.
    const left = { ...space("mine", "main"), returnTo: label } as SpaceMeta;
    expect(
      planRemoteSpaces({
        spaces: [space("default", "main"), left],
        windowLabel: label,
        headless: false,
        deviceName: "Laptop",
      }),
    ).toEqual({ kind: "create", name: "Laptop" });
  });

  it("makes its own space when a headless main holds none", () => {
    expect(
      planRemoteSpaces({
        spaces: [space("other", "remote-ffff")],
        windowLabel: label,
        headless: true,
        deviceName: null,
      }),
    ).toEqual({ kind: "create", name: "Browser" });
  });
});

describe("createRemoteSpacesPlanner", () => {
  const label = "remote-a1b2";
  const planner = () =>
    createRemoteSpacesPlanner({
      windowLabel: label,
      headless: false,
      deviceName: "Phone",
    });

  it("does not ask again after a move from a headless main rolled back", () => {
    // The loop seen live: each rollback rewrote the registry, and a main space
    // (no returnTo) was asked for again on every write, dozens a second.
    const plan = createRemoteSpacesPlanner({
      windowLabel: label,
      headless: true,
      deviceName: "Phone",
    });
    expect(plan.plan([space("default", "main")])).toEqual({
      kind: "take",
      spaceIds: ["default"],
    });
    const rolledBack = { ...space("default", "main"), updatedAt: 1 };
    expect(plan.plan([rolledBack])).toEqual({ kind: "none" });
    expect(plan.plan([{ ...rolledBack, updatedAt: 2 }])).toEqual({
      kind: "none",
    });
  });

  it("creates its own space only once", () => {
    const plan = planner();
    expect(plan.plan([space("default", "main")])).toEqual({
      kind: "create",
      name: "Phone",
    });
    expect(plan.plan([space("default", "main"), space("mine", label)])).toEqual(
      { kind: "none" },
    );
    expect(plan.plan([space("default", "main")])).toEqual({ kind: "none" });
  });
});

describe("window kinds", () => {
  it("treats main and browser sessions as home windows, not space windows", () => {
    expect(isHomeWindow("main")).toBe(true);
    expect(isHomeWindow("remote-a1b2")).toBe(true);
    expect(isHomeWindow("space-abc")).toBe(false);
    expect(isHomeWindow("settings")).toBe(false);
    expect(isRemoteWindowLabel("remote-a1b2")).toBe(true);
    expect(isRemoteWindowLabel("main")).toBe(false);
  });
});
