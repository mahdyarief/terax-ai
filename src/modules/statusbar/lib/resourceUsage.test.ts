import { describe, expect, it } from "vitest";
import {
  formatBytes,
  formatResourceUsage,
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
  ...over,
});

describe("formatBytes", () => {
  it("uses M below a gigabyte and G above", () => {
    expect(formatBytes(340 * MIB)).toBe("340M");
    expect(formatBytes(5.25 * GIB)).toBe("5.3G");
    expect(formatBytes(15.6 * GIB)).toBe("16G");
    expect(formatBytes(0)).toBe("0M");
  });
});

describe("formatResourceUsage", () => {
  it("gives a short label and the details for each figure", () => {
    const shown = formatResourceUsage(usage());
    expect(shown.cpu).toEqual({ label: "CPU 12%", busy: false });
    expect(shown.memory).toEqual({
      label: "RAM 5.2/16G",
      detail: "33% of 16G in use",
      busy: false,
    });
    expect(shown.terax).toBe("Terax 340M");
    expect(shown.load).toBe("Load 0.82");
  });

  it("flags a busy CPU and nearly full memory", () => {
    const shown = formatResourceUsage(
      usage({ cpuPercent: 91, memUsedBytes: 15 * GIB }),
    );
    expect(shown.cpu.busy).toBe(true);
    expect(shown.memory.busy).toBe(true);
  });

  it("leaves out the load average where the host has none", () => {
    expect(formatResourceUsage(usage({ load1: null })).load).toBeNull();
  });

  it("never divides by zero on a host that reports no memory", () => {
    const shown = formatResourceUsage(
      usage({ memUsedBytes: 0, memTotalBytes: 0 }),
    );
    expect(shown.memory.detail).toBe("0% of 0M in use");
    expect(shown.memory.busy).toBe(false);
  });
});
