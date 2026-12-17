// Rows 161/113: host resources formatting. Ported from React resourceUsage.ts.
import type { FolderSize, ResourceUsage_Serialize } from "@/core/commands";
import type { ScopedResourceSnapshot } from "@/web/remoteApi";

export type ResourceUsage = ResourceUsage_Serialize;
/** Scoped remote snapshot → the same form as the native host probe (§3.2). */
export function scopedResourceUsage(s: ScopedResourceSnapshot): ResourceUsage {
  return {
    cpuPercent: s.cpuPercent,
    cpuCount: s.cpuCount,
    memUsedBytes: s.memUsedBytes,
    memTotalBytes: s.memTotalBytes,
    hostName: null,
    // The scoped probe reads the disk holding the space's folder.
    disks: s.disk && s.disk.totalBytes > 0
      ? [{ mountPoint: "/", name: "", usedBytes: s.disk.usedBytes, totalBytes: s.disk.totalBytes, removable: false }]
      : [],
    teraxBytes: 0,
    load1: null,
  } as ResourceUsage;
}
export type { FolderSize };
type UsageLevel = "calm" | "warm" | "busy";
const WARM_PERCENT = 70;
const BUSY_CPU_PERCENT = 85;
const BUSY_MEMORY_PERCENT = 90;
const BUSY_DISK_PERCENT = 90;
const MIB = 1024 ** 2, GIB = 1024 ** 3, TIB = 1024 ** 4;
const scaled = (v: number, u: string) => (v < 10 ? `${v.toFixed(1)}${u}` : `${Math.round(v)}${u}`);
function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0M";
  if (bytes < GIB) return `${Math.round(bytes / MIB)}M`;
  if (bytes < 1000 * GIB) return scaled(bytes / GIB, "G");
  return scaled(bytes / TIB, "T");
}
export function formatSize(bytes: number): string { return formatBytes(bytes).replace(/([MGT])$/, " $1B"); }
export type DiskInfo = ResourceUsage_Serialize["disks"][number];
export type ShownDisk = { label: string; percent: number; level: UsageLevel; used: string; total: string };
const clamp = (v: number) => Math.min(100, Math.max(0, Math.round(v)));
function level(p: number, busy: number): UsageLevel { return p >= busy ? "busy" : p >= WARM_PERCENT ? "warm" : "calm"; }
/** The disk holding `path`: the one with the longest mount point above it. */
export function diskFor(path: string | null | undefined, disks: readonly DiskInfo[]): DiskInfo | null {
  if (!path) return null;
  const norm = (p: string) => {
    const f = p.replace(/\\/g, "/");
    const t = f.length > 1 ? f.replace(/\/+$/, "") : f;
    return /^[a-z]:/i.test(f) ? t.toLowerCase() : t || "/";
  };
  const target = norm(path);
  let best: DiskInfo | null = null;
  for (const disk of disks) {
    const mount = norm(disk.mountPoint);
    const holds = mount === "/" || target === mount || target.startsWith(mount.endsWith("/") ? mount : `${mount}/`);
    if (holds && mount.length > (best ? norm(best.mountPoint).length : -1)) best = disk;
  }
  return best;
}
export function formatDisk(disk: DiskInfo): ShownDisk {
  const pct = disk.totalBytes > 0 ? clamp((disk.usedBytes / disk.totalBytes) * 100) : 0;
  const used = formatBytes(disk.usedBytes), total = formatBytes(disk.totalBytes);
  const same = used.slice(-1) === total.slice(-1);
  return { label: `Disk ${same ? used.slice(0, -1) : used}/${total}`, percent: pct, level: level(pct, BUSY_DISK_PERCENT), used: formatSize(disk.usedBytes), total: formatSize(disk.totalBytes) };
}
const plural = (n: number, one: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : `${one}s`}`;
export function formatFolderSize(s: FolderSize): { size: string; detail: string } {
  const parts = [`${plural(s.files, "file")} in ${plural(s.folders, "folder")}`];
  if (!s.complete) parts.push("still counting when it stopped");
  if (s.unreadable > 0) parts.push(`${s.unreadable} unreadable`);
  return { size: `${s.complete ? "" : "≥ "}${formatSize(s.bytes)}`, detail: parts.join(", ") };
}
export type Shown = { host: string | null; cpu: { label: string; percent: number | null; level: UsageLevel; cores: string }; memory: { label: string; percent: number; level: UsageLevel; used: string; total: string }; terax: string; load: string | null };
export function formatResourceUsage(u: ResourceUsage): Shown {
  const cpuPct = u.cpuPercent === null || u.cpuPercent === undefined ? null : clamp(u.cpuPercent);
  const memPct = u.memTotalBytes > 0 ? clamp((u.memUsedBytes / u.memTotalBytes) * 100) : 0;
  return {
    host: u.hostName?.trim() || null,
    cpu: { label: cpuPct === null ? "CPU —" : `CPU ${cpuPct}%`, percent: cpuPct, level: cpuPct === null ? "calm" : level(cpuPct, BUSY_CPU_PERCENT), cores: u.cpuCount === 1 ? "1 core" : `${u.cpuCount} cores` },
    memory: { label: `RAM ${formatBytes(u.memUsedBytes).replace(/[MG]$/, "")}/${formatBytes(u.memTotalBytes)}`, percent: memPct, level: level(memPct, BUSY_MEMORY_PERCENT), used: formatSize(u.memUsedBytes), total: formatSize(u.memTotalBytes) },
    terax: formatSize(u.teraxBytes),
    load: u.load1 === null || u.load1 === undefined ? null : u.load1.toFixed(2),
  };
}
