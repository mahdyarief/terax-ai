import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MonitorAppSwitch } from "./RemoteApp";

describe("MonitorAppSwitch", () => {
  it("switches to the full app for a device with app access", () => {
    const html = renderToStaticMarkup(
      createElement(MonitorAppSwitch, {
        grant: { input: true, tabs: true, app: true },
      }),
    );
    expect(html).toContain('href="/app/"');
    expect(html).toContain("Monitor");
    expect(html).toContain("App");
    expect(html).toContain('aria-current="page"');
  });

  it("shows App disabled, with a hint, without the grant", () => {
    for (const grant of [
      { input: true, tabs: true, app: false },
      { input: true, tabs: true },
    ]) {
      const html = renderToStaticMarkup(
        createElement(MonitorAppSwitch, { grant }),
      );
      expect(html).not.toContain('href="/app/"');
      expect(html).toContain('aria-disabled="true"');
      expect(html).toContain("Allow App for this device on the desktop");
    }
  });
});
