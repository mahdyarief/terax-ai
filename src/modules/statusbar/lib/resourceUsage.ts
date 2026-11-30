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
  /** Every real disk on the host, largest first. */
  disks: DiskInfo[];
};

export type DiskInfo = {
  /** `/`, `/home`, `C:\`. */
  mountPoint: string;
  name: string;
  usedBytes: number;
  totalBytes: number;
  removable: boolean;
};

/** One reading of `sys_folder_size`. */
export type FolderSize = {
  bytes: number;
  files: number;
  folders: number;
  /** False when the walk ran out of time: the figures are a lower bound. */
  complete: boolean;
  unreadable: number;
};

/** How loaded a figure is: tints its bar and, when busy, the status bar text. */
export type UsageLevel = "calm" | "warm" | "busy";

/** At or above these a figure is warm, then busy. */
export const WARM_PERCENT = 70;
export const BUSY_CPU_PERCENT = 85;
export const BUSY_MEMORY_PERCENT = 90;
export const BUSY_DISK_PERCENT = 90;

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const TIB = 1024 ** 4;

const scaled = (value: number, unit: string) =>
  value < 10 ? `${value.toFixed(1)}${unit}` : `${Math.round(value)}${unit}`;

/** Compact sizes for the status bar: 340M, 5.3G, 16G, 1.8T. */
export function formatBytes(bytes: number): string {
  if (bytes < GIB) return `${Math.round(bytes / MIB)}M`;
  // 1000G and up reads as T, so a disk never shows four digits.
  if (bytes < 1000 * GIB) return scaled(bytes / GIB, "G");
  return scaled(bytes / TIB, "T");
}

/** Readable sizes for the card: 340 MB, 5.3 GB, 1.8 TB. */
export function formatSize(bytes: number): string {
  return formatBytes(bytes).replace(/([MGT])$/, " $1B");
}

/** Lower-cased, forward slashes, no trailing slash (but `/` stays `/`). */
function normalizePath(path: string): string {
  const forward = path.replace(/\\/g, "/");
  const windows = /^[a-z]:/i.test(forward);
  const trimmed = forward.length > 1 ? forward.replace(/\/+$/, "") : forward;
  return windows ? trimmed.toLowerCase() : trimmed || "/";
}

/** The disk holding `path`: the one with the longest mount point above it. */
export function diskFor(path: string | null, disks: DiskInfo[]): DiskInfo | null {
  if (!path) return null;
  const target = normalizePath(path);
  let best: DiskInfo | null = null;
  let bestLength = -1;
  for (const disk of disks) {
    const mount = normalizePath(disk.mountPoint);
    const holds =
      mount === "/" ||
      target === mount ||
      target.startsWith(mount.endsWith("/") ? mount : `${mount}/`);
    if (holds && mount.length > bestLength) {
      best = disk;
      bestLength = mount.length;
    }
  }
  return best;
}

export type ShownDisk = {
  label: string;
  percent: number;
  level: UsageLevel;
  used: string;
  total: string;
};

export function formatDisk(disk: DiskInfo): ShownDisk {
  const percent =
    disk.totalBytes > 0
      ? clampPercent((disk.usedBytes / disk.totalBytes) * 100)
      : 0;
  const used = formatBytes(disk.usedBytes);
  const total = formatBytes(disk.totalBytes);
  // "120/800G" when both share a unit, "500M/1.8T" when they don't.
  const sameUnit = used.slice(-1) === total.slice(-1);
  return {
    label: `Disk ${sameUnit ? used.slice(0, -1) : used}/${total}`,
    percent,
    level: level(percent, BUSY_DISK_PERCENT),
    used: formatSize(disk.usedBytes),
    total: formatSize(disk.totalBytes),
  };
}

const plural = (count: number, one: string) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : `${one}s`}`;

export function formatFolderSize(size: FolderSize): { size: string; detail: string } {
  const parts = [`${plural(size.files, "file")} in ${plural(size.folders, "folder")}`];
  if (!size.complete) parts.push("still counting when it stopped");
  if (size.unreadable > 0) parts.push(`${size.unreadable} unreadable`);
  return {
    size: `${size.complete ? "" : "≥ "}${formatSize(size.bytes)}`,
    detail: parts.join(", "),
  };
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
