import { describe, expect, it } from "vitest";
import { type HostStatus, hostRowText } from "./host";

const status = (overrides: Partial<HostStatus>): HostStatus => ({
  enabled: true,
  running: false,
  version: null,
  instance: null,
  shells: 0,
  reason: null,
  ...overrides,
});

describe("hostRowText", () => {
  it("shows the error when the status could not be read", () => {
    expect(
      hostRowText({ kind: "error", message: "Command is not allowed." }),
    ).toBe("couldn't read status: Command is not allowed.");
  });

  it("shows the reason only when the status says so", () => {
    expect(
      hostRowText({
        kind: "ok",
        status: status({
          reason:
            "the terminal host is not in this build (its agent is missing)",
        }),
      }),
    ).toBe("the terminal host is not in this build (its agent is missing)");
  });

  it("says not running when the status gives no reason", () => {
    expect(hostRowText({ kind: "ok", status: status({}) })).toBe("not running");
  });

  it("counts the running shells and their version", () => {
    expect(
      hostRowText({
        kind: "ok",
        status: status({ running: true, shells: 3, version: "0.9.9-dy" }),
      }),
    ).toBe("3 running · v0.9.9-dy");
    expect(
      hostRowText({
        kind: "ok",
        status: status({ running: true, shells: 1 }),
      }),
    ).toBe("1 running");
  });

  it("shows nothing while loading", () => {
    expect(hostRowText({ kind: "loading" })).toBe("");
  });
});
