// Rows 161/189-status: tap opens card; ssh never calls local sysFolderSize.
import { render } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  sysResourceUsage: vi.fn(async () => ({
    cpuPercent: 12,
    memUsedBytes: 4_000_000_000,
    memTotalBytes: 16_000_000_000,
    teraxBytes: 300_000_000,
    load1: 0.5,
    cpuCount: 8,
    hostName: "host",
    disks: [],
  })),
  sysFolderSize: vi.fn(async () => ({
    bytes: 1_000_000,
    files: 3,
    folders: 1,
    complete: true,
    unreadable: 0,
  })),
}));
const scoped = vi.hoisted(() => ({
  sysResourceSnapshot: vi.fn(async () => ({
    sampledAt: 1,
    cpuPercent: 33,
    cpuCount: 4,
    memUsedBytes: 2_000_000_000,
    memTotalBytes: 8_000_000_000,
    disk: { usedBytes: 10_000_000_000, totalBytes: 20_000_000_000 },
    folderBytes: 4_000_000,
    folderTruncated: false,
  })),
}));
vi.mock("@/web/remoteApi", () => scoped);
const remoteWorkspace = vi.hoisted(() => ({ remote: false }));
vi.mock("@/core/remoteWorkspace", () => ({
  isRemoteWorkspace: () => remoteWorkspace.remote,
}));
vi.mock("@/core/commands", () => ({ commands: native }));

import { ResourceUsagePill } from "../ResourceUsagePill";

describe("ResourceUsagePill", () => {
  it("shows pending then usage", async () => {
    const { findByText, queryByLabelText } = render(() => (
      <ResourceUsagePill folder="/repo" environment={null} />
    ));
    // Hidden until the first sample, like the React pill.
    expect(queryByLabelText("Host resources")).toBeNull();
    expect(await findByText(/CPU 12%/)).toBeTruthy();
  });
  it("remote folder does not call local sysFolderSize", async () => {
    native.sysFolderSize.mockClear();
    const { findByText } = render(() => (
      <ResourceUsagePill
        folder="/remote/repo"
        environment={
          {
            kind: "ssh",
            hostId: "h",
            host: "x",
            user: "u",
            remotePath: "/remote",
          } as any
        }
      />
    ));
    await findByText(/CPU 12%/);
    expect(native.sysFolderSize).not.toHaveBeenCalled();
  });
  it("portals the card out of the compact footer with viewport bounds", async () => {
    const view = render(() => (
      <div data-testid="footer" style={{ overflow: "hidden" }}>
        <ResourceUsagePill folder="/repo" environment={null} compact />
      </div>
    ));
    await view.findByLabelText("Host resources");
    view.getByLabelText("Host resources").click();
    // Portaled content lives outside `container`; the default queries only see it.
    await vi.waitFor(() =>
      expect(
        view.baseElement.querySelector(
          '[role="dialog"][aria-label="Resource usage"]',
        ),
      ).not.toBeNull(),
    );
    const dialog = view.baseElement.querySelector(
      '[role="dialog"][aria-label="Resource usage"]',
    )!;
    expect(dialog.closest('[data-testid="footer"]')).toBeNull();
    const classes = dialog.getAttribute("class") ?? "";
    expect(classes).toContain("fixed");
    expect(classes).toContain("max-h-[min(70vh,320px)]");
    expect(classes).toContain("max-w-[calc(100vw-16px)]");
    expect(classes).toContain("overflow-y-auto");
  });

  it("clamps the card inside the viewport (position)", async () => {
    const view = render(() => (
      <ResourceUsagePill folder="/repo" environment={null} compact />
    ));
    await view.findByLabelText("Host resources");
    const button = view.getByLabelText("Host resources") as HTMLButtonElement;
    // Button near the left edge: right edge at 60px.
    button.getBoundingClientRect = () =>
      ({
        top: 800,
        bottom: 824,
        left: 10,
        right: 60,
        width: 50,
        height: 24,
        x: 10,
        y: 800,
        toJSON: () => ({}),
      }) as DOMRect;
    button.focus();
    await vi.waitFor(() =>
      expect(
        view.baseElement.querySelector(
          '[role="dialog"][aria-label="Resource usage"]',
        ),
      ).not.toBeNull(),
    );
    const dialog = view.baseElement.querySelector(
      '[role="dialog"][aria-label="Resource usage"]',
    ) as HTMLElement;
    const right = Number.parseFloat(dialog.style.right);
    const cardWidth = Math.min(288, window.innerWidth - 16);
    const leftEdge = window.innerWidth - right - cardWidth;
    // Unclamped right would be window.innerWidth-60, pushing the left edge off screen.
    expect(leftEdge).toBeGreaterThanOrEqual(8);
    expect(right).toBeLessThanOrEqual(window.innerWidth - 8 - cardWidth);
  });

  it("remote mode only calls sys_resource_snapshot and never the host probes", async () => {
    remoteWorkspace.remote = true;
    native.sysFolderSize.mockClear();
    native.sysResourceUsage.mockClear();
    scoped.sysResourceSnapshot.mockClear();
    try {
      const view = render(() => (
        <ResourceUsagePill folder="/work" spaceId="space-1" visible />
      ));
      expect(await view.findByText(/CPU 33%/)).toBeTruthy();
      expect(scoped.sysResourceSnapshot).toHaveBeenCalledWith("space-1");
      expect(scoped.sysResourceSnapshot).toHaveBeenCalledTimes(1);
      expect(native.sysResourceUsage).not.toHaveBeenCalled();
      expect(native.sysFolderSize).not.toHaveBeenCalled();
      // The card shows the scoped space disk/folder, never a host name.
      view.getByLabelText("Host resources").click();
      await vi.waitFor(() =>
        expect(view.baseElement.textContent).toContain("Space folder: 4 MB"),
      );
      expect(view.queryByText(/hostName/i)).toBeNull();
      view.unmount();
    } finally {
      remoteWorkspace.remote = false;
    }
  });
});
