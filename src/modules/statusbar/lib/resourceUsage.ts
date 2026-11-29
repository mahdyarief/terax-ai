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
};

/** Above these the figure is tinted, so a loaded host stands out. */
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

export type ShownResourceUsage = {
  cpu: { label: string; busy: boolean };
  memory: { label: string; detail: string; busy: boolean };
  terax: string;
  load: string | null;
};

export function formatResourceUsage(usage: ResourceUsage): ShownResourceUsage {
  const cpu = Math.round(usage.cpuPercent);
  const memPercent =
    usage.memTotalBytes > 0
      ? Math.round((usage.memUsedBytes / usage.memTotalBytes) * 100)
      : 0;
  const total = formatBytes(usage.memTotalBytes);
  return {
    cpu: { label: `CPU ${cpu}%`, busy: cpu >= BUSY_CPU_PERCENT },
    memory: {
      label: `RAM ${formatBytes(usage.memUsedBytes).replace(/[MG]$/, "")}/${total}`,
      detail: `${memPercent}% of ${total} in use`,
      busy: memPercent >= BUSY_MEMORY_PERCENT,
    },
    terax: `Terax ${formatBytes(usage.teraxBytes)}`,
    load: usage.load1 === null ? null : `Load ${usage.load1.toFixed(2)}`,
  };
}
