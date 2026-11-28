import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ModeSwitcher } from "./ModeSwitcher";

describe("ModeSwitcher", () => {
  it("links to the monitor and marks the app as the current view", () => {
    const html = renderToStaticMarkup(
      createElement(TooltipProvider, null, createElement(ModeSwitcher)),
    );
    expect(html).toContain('href="/monitor"');
    expect(html).toContain("Monitor");
    expect(html).toMatch(/aria-current="page"[^>]*>App</);
  });
});
