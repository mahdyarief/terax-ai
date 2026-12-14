// Rows 161/189-status: tap opens card; ssh never calls local sysFolderSize.
import { render } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  sysResourceUsage: vi.fn(async () => ({
    cpuPercent: 12, memUsedBytes: 4_000_000_000, memTotalBytes: 16_000_000_000,
    teraxBytes: 300_000_000, load1: 0.5, cpuCount: 8, hostName: "host", disks: [],
  })),
  sysFolderSize: vi.fn(async () => ({ bytes: 1_000_000, files: 3, folders: 1, complete: true, unreadable: 0 })),
}));
vi.mock("@/core/commands", () => ({ commands: native }));

import { ResourceUsagePill } from "../ResourceUsagePill";

describe("ResourceUsagePill", () => {
  it("shows pending then usage", async () => {
    const { findByText, getByLabelText } = render(() => <ResourceUsagePill folder="/repo" environment={null} />);
    expect(getByLabelText("Host resources")).toBeTruthy();
    expect(await findByText(/CPU 12%/)).toBeTruthy();
  });
  it("remote folder does not call local sysFolderSize", async () => {
    native.sysFolderSize.mockClear();
    const { findByText } = render(() => (
      <ResourceUsagePill folder="/remote/repo" environment={{ kind: "ssh", hostId: "h", host: "x", user: "u", remotePath: "/remote" } as any} />
    ));
    await findByText(/CPU 12%/);
    expect(native.sysFolderSize).not.toHaveBeenCalled();
  });
});
