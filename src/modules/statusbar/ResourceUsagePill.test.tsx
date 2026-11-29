import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => {} }));

const { ResourceUsageView } = await import("./ResourceUsagePill");
const { TooltipProvider } = await import("@/components/ui/tooltip");

const GIB = 1024 ** 3;

describe("ResourceUsageView", () => {
  it("shows host CPU and RAM, tinting the figure that is busy", () => {
    const html = renderToStaticMarkup(
      createElement(
        TooltipProvider,
        null,
        createElement(ResourceUsageView, {
          usage: {
            cpuPercent: 93,
            memUsedBytes: 4 * GIB,
            memTotalBytes: 16 * GIB,
            teraxBytes: 300 * 1024 ** 2,
            load1: 1.5,
            cpuCount: 8,
            hostName: "aspirexc",
          },
        }),
      ),
    );
    expect(html).toContain("CPU 93%");
    expect(html).toContain("RAM 4.0/16G");
    expect(html.match(/text-amber-600/g)).toHaveLength(1);
  });
});
