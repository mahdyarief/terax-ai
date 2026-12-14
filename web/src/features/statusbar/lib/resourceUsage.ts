// Rows 161/113: host resources formatting. Ported from React resourceUsage.ts.
import type { FolderSize, ResourceUsage_Serialize } from "@/core/commands";

export type ResourceUsage = ResourceUsage_Serialize;
export type { FolderSize };
export type UsageLevel = "calm" | "warm" | "busy";
export const WARM_PERCENT = 70;
export const BUSY_CPU_PERCENT = 85;
export const BUSY_MEMORY_PERCENT = 90;
export const BUSY_DISK_PERCENT = 90;
const MIB = 1024 ** 2, GIB = 1024 ** 3, TIB = 1024 ** 4;
const scaled = (v: number, u: string) => (v < 10 ? `${v.toFixed(1)}${u}` : `${Math.round(v)}${u}`);
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0M";
  if (bytes < GIB) return `${Math.round(bytes / MIB)}M`;
  if (bytes < 1000 * GIB) return scaled(bytes / GIB, "G");
  return scaled(bytes / TIB, "T");
}
export function formatSize(bytes: number): string { return formatBytes(bytes).replace(/([MGT])$/, " $1B"); }
function normalizePath(path: string): string {
  const f = path.replace(/\\/g, "/");
  const w = /^[a-z]:/i.test(f);
  const t = f.length > 1 ? f.replace(/\/+$/, "") : f;
  return w ? t.toLowerCase() : t || "/";
}
export type DiskInfo = ResourceUsage_Serialize["disks"][number];
export function diskFor(path: string | null, disks: readonly DiskInfo[]): DiskInfo | null {
  if (!path) return null;
  const target = normalizePath(path);
  let best: DiskInfo | null = null, bestLen = -1;
  for (const d of disks) {
    const m = normalizePath(d.mountPoint);
    const holds = m === "/" || target === m || target.startsWith(m.endsWith("/") ? m : `${m}/`);
    if (holds && m.length > bestLen) { best = d; bestLen = m.length; }
  }
  return best;
}
export type ShownDisk = { label: string; percent: number; level: UsageLevel; used: string; total: string };
const clamp = (v: number) => Math.min(100, Math.max(0, Math.round(v)));
function level(p: number, busy: number): UsageLevel { return p >= busy ? "busy" : p >= WARM_PERCENT ? "warm" : "calm"; }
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
/** Row 161: folder shown in the card. One selected dir, else explorer root. */
export function focusedFolder(root: string | null, selected: ReadonlySet<string>, isDir: (p: string) => boolean): string | null {
  if (!root) return null;
  if (selected.size === 1) { const [only] = selected; if (only && isDir(only)) return only; }
  return root;
}
