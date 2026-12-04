import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TerminalConnectingOverlay } from "./TerminalConnectingOverlay";

const render = (props: Parameters<typeof TerminalConnectingOverlay>[0]) =>
  renderToStaticMarkup(createElement(TerminalConnectingOverlay, props));

describe("TerminalConnectingOverlay", () => {
  it("says it is connecting while the PTY is on its way", () => {
    const html = render({ waited: false, onRetry: () => {} });
    expect(html).toContain("Connecting terminal…");
    expect(html).toContain("role=\"status\"");
    expect(html).toContain("terax-progress-sweep");
    expect(html).not.toContain("<button");
  });

  it("offers Retry when waiting is all it can do", () => {
    const html = render({ waited: true, onRetry: () => {} });
    expect(html).toContain(">Retry</button>");
    expect(html).not.toContain("Bring terminals back");
    expect(html).not.toContain("terax-progress-sweep");
  });

  it("offers to bring the terminals back when the space is elsewhere", () => {
    const html = render({ waited: true, onRetry: () => {}, onBringBack: () => {} });
    expect(html).toContain(">Bring terminals back</button>");
    expect(html).toContain(">Retry</button>");
  });
});
