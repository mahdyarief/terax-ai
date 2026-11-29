import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => {} }));

const { ResourceUsageView, StorageSection } = await import("./ResourceUsagePill");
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
            disks: [],
          },
        }),
      ),
    );
    expect(html).toContain("CPU 93%");
    expect(html).toContain("RAM 4.0/16G");
    expect(html.match(/text-amber-600/g)).toHaveLength(1);
  });

  const disks = [
    { mountPoint: "/home", name: "/dev/home", usedBytes: 120 * GIB, totalBytes: 800 * GIB, removable: false },
    { mountPoint: "/", name: "/dev/root", usedBytes: 95 * GIB, totalBytes: 100 * GIB, removable: false },
  ];
  const base = {
    cpuPercent: 5,
    memUsedBytes: 4 * GIB,
    memTotalBytes: 16 * GIB,
    teraxBytes: 300 * 1024 ** 2,
    load1: null,
    cpuCount: 8,
    hostName: "aspirexc",
    disks,
  };
  const render = (props: Record<string, unknown>) =>
    renderToStaticMarkup(
      createElement(TooltipProvider, null, createElement(ResourceUsageView, { usage: base, open: true, ...props })),
    );

  it("names the disk of the explorer's folder in the status bar", () => {
    expect(render({ folder: "/home/dy/code" })).toContain("Disk 120/800G");
    expect(render({ folder: "/etc" })).toContain("Disk 95/100G");
    // No folder: the largest disk.
    expect(render({})).toContain("Disk 120/800G");
  });

  const card = (props: Record<string, unknown>) =>
    renderToStaticMarkup(
      createElement(StorageSection, {
        usage: base,
        folder: null,
        folderSize: null,
        folderNote: null,
        ...props,
      }),
    );

  it("shows the folder's size and every disk in the card", () => {
    const html = card({
      folder: "/home/dy/code",
      folderSize: {
        status: "done",
        size: { bytes: 5.25 * GIB, files: 1200, folders: 30, complete: true, unreadable: 0 },
      },
    });
    expect(html).toContain("code");
    expect(html).toContain("5.3 GB");
    expect(html).toContain("1,200 files in 30 folders");
    expect(html).toContain("All disks");
    expect(html).toContain("95 GB / 100 GB");
  });

  it("says it is counting, and why an SSH folder has no figures", () => {
    expect(card({ folder: "/home/dy/code", folderSize: { status: "counting" } })).toContain("Counting…");
    expect(
      card({ folderNote: "Folder storage is shown for local workspaces, not SSH." }),
    ).toContain("not SSH");
  });
});
