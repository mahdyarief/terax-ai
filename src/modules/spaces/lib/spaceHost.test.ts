import { describe, expect, it } from "vitest";
import { describeSpaceHost } from "./spaceHost";

describe("describeSpaceHost", () => {
  const devices = [{ id: "e43a21f3952740c9", name: "Poco" }];

  it("names a browser session after its paired device", () => {
    expect(describeSpaceHost("remote-e43a21f3952740c9", devices)).toBe("on Poco");
  });

  it("falls back when the device is unknown or the list did not load", () => {
    expect(describeSpaceHost("remote-ffff", devices)).toBe("on another device");
    expect(describeSpaceHost("remote-e43a21f3952740c9", [])).toBe(
      "on another device",
    );
  });

  it("names main and focus windows", () => {
    expect(describeSpaceHost("main", devices)).toBe("in the host's main window");
    expect(describeSpaceHost("space-abc", devices)).toBe("in a focus window");
  });
});
