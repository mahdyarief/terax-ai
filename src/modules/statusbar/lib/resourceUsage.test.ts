import { describe, expect, it } from "vitest";
import {
  formatBytes,
  formatResourceUsage,
  formatSize,
  type ResourceUsage,
} from "./resourceUsage";

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

const usage = (over: Partial<ResourceUsage> = {}): ResourceUsage => ({
  cpuPercent: 12.4,
  memUsedBytes: 5.2 * GIB,
  memTotalBytes: 16 * GIB,
  teraxBytes: 340 * MIB,
  load1: 0.823,
  cpuCount: 8,
  hostName: "aspirexc",
  ...over,
});

describe("formatBytes", () => {
  it("uses M below a gigabyte and G above", () => {
    expect(formatBytes(340 * MIB)).toBe("340M");
    expect(formatBytes(5.25 * GIB)).toBe("5.3G");
    expect(formatBytes(15.6 * GIB)).toBe("16G");
    expect(formatBytes(0)).toBe("0M");
  });

  it("spells the unit out for the card", () => {
    expect(formatSize(340 * MIB)).toBe("340 MB");
    expect(formatSize(5.25 * GIB)).toBe("5.3 GB");
  });
});

describe("formatResourceUsage", () => {
  it("gives the status bar labels and the card's figures", () => {
    const shown = formatResourceUsage(usage());
    expect(shown.host).toBe("aspirexc");
    expect(shown.cpu).toEqual({
      label: "CPU 12%",
      percent: 12,
      level: "calm",
      cores: "8 cores",
    });
    expect(shown.memory).toEqual({
      label: "RAM 5.2/16G",
      percent: 33,
      level: "calm",
      used: "5.2 GB",
      total: "16 GB",
    });
    expect(shown.terax).toBe("340 MB");
    expect(shown.load).toBe("0.82");
  });

  it("grades load as calm, warm and busy", () => {
    expect(formatResourceUsage(usage({ cpuPercent: 72 })).cpu.level).toBe("warm");
    expect(formatResourceUsage(usage({ cpuPercent: 91 })).cpu.level).toBe("busy");
    expect(
      formatResourceUsage(usage({ memUsedBytes: 15 * GIB })).memory.level,
    ).toBe("busy");
  });

  it("leaves out the load average and host name where the host has none", () => {
    const shown = formatResourceUsage(usage({ load1: null, hostName: " " }));
    expect(shown.load).toBeNull();
    expect(shown.host).toBeNull();
  });

  it("never divides by zero or overflows a bar", () => {
    const empty = formatResourceUsage(
      usage({ memUsedBytes: 0, memTotalBytes: 0, cpuPercent: 100.4 }),
    );
    expect(empty.memory.percent).toBe(0);
    expect(empty.memory.level).toBe("calm");
    expect(empty.cpu.percent).toBe(100);
  });
});
