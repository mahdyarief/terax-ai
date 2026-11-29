/** One reading of `sys_resource_usage`: the host Terax runs on. */
export type ResourceUsage = {
  /** All cores together, 0–100. */
  cpuPercent: number;
  memUsedBytes: number;
  memTotalBytes: number;
  /** Terax and every process it started (shells, their jobs). */
  teraxBytes: number;
  /** One-minute load average; null where the host has none (Windows). */
  load1: number | null;
  cpuCount: number;
  hostName: string | null;
};

/** How loaded a figure is: tints its bar and, when busy, the status bar text. */
export type UsageLevel = "calm" | "warm" | "busy";

/** At or above these a figure is warm, then busy. */
export const WARM_PERCENT = 70;
export const BUSY_CPU_PERCENT = 85;
export const BUSY_MEMORY_PERCENT = 90;

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

/** Compact sizes for the status bar: 340M, 5.3G, 16G. */
export function formatBytes(bytes: number): string {
  if (bytes < GIB) return `${Math.round(bytes / MIB)}M`;
  const gib = bytes / GIB;
  return gib < 10 ? `${gib.toFixed(1)}G` : `${Math.round(gib)}G`;
}

/** Readable sizes for the card: 340 MB, 5.3 GB. */
export function formatSize(bytes: number): string {
  return formatBytes(bytes).replace(/([MG])$/, " $1B");
}

function level(percent: number, busy: number): UsageLevel {
  if (percent >= busy) return "busy";
  return percent >= WARM_PERCENT ? "warm" : "calm";
}

const clampPercent = (value: number) =>
  Math.min(100, Math.max(0, Math.round(value)));

export type ShownResourceUsage = {
  host: string | null;
  cpu: {
    label: string;
    percent: number;
    level: UsageLevel;
    cores: string;
  };
  memory: {
    label: string;
    percent: number;
    level: UsageLevel;
    used: string;
    total: string;
  };
  terax: string;
  load: string | null;
};

export function formatResourceUsage(usage: ResourceUsage): ShownResourceUsage {
  const cpu = clampPercent(usage.cpuPercent);
  const memPercent =
    usage.memTotalBytes > 0
      ? clampPercent((usage.memUsedBytes / usage.memTotalBytes) * 100)
      : 0;
  const total = formatBytes(usage.memTotalBytes);
  return {
    host: usage.hostName?.trim() || null,
    cpu: {
      label: `CPU ${cpu}%`,
      percent: cpu,
      level: level(cpu, BUSY_CPU_PERCENT),
      cores: usage.cpuCount === 1 ? "1 core" : `${usage.cpuCount} cores`,
    },
    memory: {
      label: `RAM ${formatBytes(usage.memUsedBytes).replace(/[MG]$/, "")}/${total}`,
      percent: memPercent,
      level: level(memPercent, BUSY_MEMORY_PERCENT),
      used: formatSize(usage.memUsedBytes),
      total: formatSize(usage.memTotalBytes),
    },
    terax: formatSize(usage.teraxBytes),
    load: usage.load1 === null ? null : usage.load1.toFixed(2),
  };
}
