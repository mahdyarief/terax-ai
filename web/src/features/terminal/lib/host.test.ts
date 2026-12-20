import { describe, expect, it } from "vitest";
import { hostRowText, type HostRowState, type HostStatus } from "./host";

describe("hostRowText", () => {
  it("shows running shells when the host is running", () => {
    const status: HostStatus = {
      enabled: true,
      running: true,
      version: "1.2.3",
      instance: null,
      shells: 2,
      reason: null,
    };
    const state: HostRowState = { kind: "ok", status };
    expect(hostRowText(state)).toBe("2 running · v1.2.3");
  });

  it("shows the reason when the host is stopped", () => {
    const status: HostStatus = {
      enabled: true,
      running: false,
      version: null,
      instance: null,
      shells: 0,
      reason: "host not started",
    };
    const state: HostRowState = { kind: "ok", status };
    expect(hostRowText(state)).toBe("host not started");
  });

  it("shows 'not running' when no reason is given", () => {
    const status: HostStatus = {
      enabled: false,
      running: false,
      version: null,
      instance: null,
      shells: 0,
      reason: null,
    };
    const state: HostRowState = { kind: "ok", status };
    expect(hostRowText(state)).toBe("not running");
  });

  it("shows the error message when reading status fails", () => {
    const state: HostRowState = { kind: "error", message: "boom" };
    expect(hostRowText(state)).toBe("couldn't read status: boom");
  });

  it("shows nothing while loading", () => {
    const state: HostRowState = { kind: "loading" };
    expect(hostRowText(state)).toBe("");
  });
});
