import { describe, expect, it } from "vitest";
import { formatBytes, formatDuration, formatTransfer } from "./format";

const MB = 1024 * 1024;

describe("formatBytes", () => {
  it("uses one decimal and drops a trailing .0", () => {
    expect(formatBytes(12.4 * MB)).toBe("12.4 MB");
    expect(formatBytes(80 * MB)).toBe("80 MB");
    expect(formatBytes(1024)).toBe("1 KB");
  });

  it("handles nothing and nonsense", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(-5)).toBe("0 B");
    expect(formatBytes(Number.NaN)).toBe("0 B");
  });
});

describe("formatDuration", () => {
  it("speaks seconds, minutes and hours", () => {
    expect(formatDuration(20)).toBe("20 s");
    expect(formatDuration(80)).toBe("1 m 20 s");
    expect(formatDuration(120)).toBe("2 m");
    expect(formatDuration(7500)).toBe("2 h 5 m");
    expect(formatDuration(0)).toBe("0 s");
  });
});

describe("formatTransfer", () => {
  it("gives progress, speed and time left", () => {
    const line = formatTransfer({
      done: 12.4 * MB,
      total: 80 * MB,
      startedAt: 0,
      now: 4_000,
    });
    expect(line).toBe("12.4 MB / 80 MB · 3.1 MB/s · 22 s left");
  });

  it("estimates before any byte is acknowledged", () => {
    expect(
      formatTransfer({ done: 0, total: 80 * MB, startedAt: 0, now: 0 }),
    ).toBe("0 B / 80 MB · estimating…");
  });

  it("ends at the total with no time left", () => {
    const line = formatTransfer({
      done: 80 * MB,
      total: 80 * MB,
      startedAt: 0,
      now: 10_000,
    });
    expect(line).toBe("80 MB / 80 MB · 8 MB/s · 0 s left");
  });

  it("calls an empty transfer done", () => {
    expect(
      formatTransfer({ done: 0, total: 0, startedAt: 0, now: 1000 }),
    ).toBe("0 B / 0 B · done");
  });
});
