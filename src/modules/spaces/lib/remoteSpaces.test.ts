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
    ).toEqual({ kind: "reclaim", spaceIds: ["default", "legacy"] });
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

  it("reclaims a space that returned to this device, and only that one", () => {
    const returning = { ...space("mine", "main"), returnTo: label };
    const elsewhere = { ...space("theirs", "remote-ffff"), returnTo: "remote-ffff" };
    expect(
      planRemoteSpaces({
        spaces: [space("default", "main"), returning, elsewhere],
        windowLabel: label,
        headless: false,
        deviceName: "Laptop",
      }),
    ).toEqual({ kind: "reclaim", spaceIds: ["mine"] });
  });

  it("leaves a space returning to another device alone", () => {
    const theirs = { ...space("theirs", "main"), returnTo: "remote-ffff" };
    expect(
      planRemoteSpaces({
        spaces: [space("default", "main"), theirs],
        windowLabel: label,
        headless: false,
        deviceName: "Laptop",
      }),
    ).toEqual({ kind: "create", name: "Laptop" });
  });

  it("adds a headless host's returning and main spaces without duplicates", () => {
    const returning = { ...space("mine", "main"), returnTo: label };
    expect(
      planRemoteSpaces({
        spaces: [space("default", "main"), returning, space("win", "space-win")],
        windowLabel: label,
        headless: true,
        deviceName: "Laptop",
      }),
    ).toEqual({ kind: "reclaim", spaceIds: ["mine", "default"] });
  });

  it("never takes a space parked in main for another device", () => {
    const parked = { ...space("theirs", "main"), returnTo: "remote-ffff" };
    const returning = { ...space("mine", "main"), returnTo: label };
    expect(
      planRemoteSpaces({
        spaces: [space("default", "main"), parked, returning],
        windowLabel: label,
        headless: true,
        deviceName: "Laptop",
      }),
    ).toEqual({ kind: "reclaim", spaceIds: ["mine", "default"] });
    expect(
      planRemoteSpaces({
        spaces: [parked],
        windowLabel: label,
        headless: true,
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

  it("reclaims a space that gains returnTo after boot, once", () => {
    const plan = planner();
    // Booted before the rescue landed: nothing returns here yet.
    expect(plan.plan([space("default", "main")])).toEqual({
      kind: "create",
      name: "Phone",
    });
    // The rescue lands: main holds the space and remembers this device.
    const rescued = { ...space("mine", "main"), returnTo: label };
    expect(plan.plan([space("default", "main"), rescued])).toEqual({
      kind: "reclaim",
      spaceIds: ["mine"],
    });
    // The same registry again must not ask twice.
    expect(plan.plan([space("default", "main"), rescued])).toEqual({
      kind: "none",
    });
  });

  it("asks again once the space is back here and returns later", () => {
    const plan = planner();
    const returning = { ...space("mine", "main"), returnTo: label };
    expect(plan.plan([returning])).toEqual({
      kind: "reclaim",
      spaceIds: ["mine"],
    });
    // Arrived: hosted here, returnTo forgotten on the way.
    expect(plan.plan([space("mine", label)])).toEqual({ kind: "none" });
    // It went to the monitor and is on its way back again.
    const again = { ...space("mine", "main"), returnTo: label };
    expect(plan.plan([again])).toEqual({
      kind: "reclaim",
      spaceIds: ["mine"],
    });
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
      kind: "reclaim",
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
