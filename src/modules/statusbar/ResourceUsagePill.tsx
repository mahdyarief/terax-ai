import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { isCoarsePointer } from "@/lib/coarsePointer";
import { isRemoteRuntime } from "@/lib/remoteRuntime";
import { cn } from "@/lib/utils";
import {
  ComputerTerminal01Icon,
  CpuIcon,
  DashboardSpeed01Icon,
  Folder01Icon,
  HardDriveIcon,
  ServerStack01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { useExplorerFolder } from "@/modules/explorer/lib/explorerFolder";
import { useWorkspaceEnvStore } from "@/modules/workspace";
import {
  diskFor,
  type FolderSize,
  formatDisk,
  formatFolderSize,
  formatResourceUsage,
  type ResourceUsage,
  type UsageLevel,
} from "./lib/resourceUsage";

/** How often a visible window reads the host's resources. */
export const RESOURCE_POLL_MS = 3000;

const BAR: Record<UsageLevel, string> = {
  calm: "bg-emerald-500",
  warm: "bg-amber-500",
  busy: "bg-red-500",
};

const BUSY_TEXT = "text-amber-600 dark:text-amber-400";

function Meter({
  icon,
  title,
  value,
  detail,
  percent,
  level,
}: {
  icon: typeof CpuIcon;
  title: string;
  value: string;
  detail: string;
  percent: number;
  level: UsageLevel;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <HugeiconsIcon
          icon={icon}
          size={13}
          strokeWidth={1.8}
          className="text-muted-foreground"
        />
        <span className="font-medium">{title}</span>
        <span className="ml-auto font-semibold tabular-nums">{value}</span>
      </div>
      {/* The value is in the row above; the bar only draws it. */}
      <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-muted">
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-500",
            BAR[level],
          )}
          style={{ width: `${percent}%` }}
        />
      </div>
      <span className="text-[10px] text-muted-foreground tabular-nums">
        {detail}
      </span>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-lg bg-muted/60 px-2.5 py-2">
      <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
        {label}
      </span>
      <span className="text-[13px] font-semibold tabular-nums">{value}</span>
      <span className="text-[10px] text-muted-foreground">{hint}</span>
    </div>
  );
}

/** What the card knows about the explorer's folder's size. */
export type FolderSizeState =
  | { status: "counting" }
  | { status: "done"; size: FolderSize }
  | { status: "failed" };

function baseName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

function DiskRow({ mount, percent, level, detail }: {
  mount: string;
  percent: number;
  level: UsageLevel;
  detail: string;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1">
      <span className="truncate font-mono text-[10px]" title={mount}>{mount}</span>
      <span className="text-[10px] text-muted-foreground tabular-nums">{detail}</span>
      <div aria-hidden className="col-span-2 h-1 overflow-hidden rounded-full bg-muted">
        <div className={cn("h-full rounded-full", BAR[level])} style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

/**
 * The card's storage part: the disk holding the explorer's folder, that
 * folder's size, and every disk on the host.
 */
export function StorageSection({
  usage,
  folder,
  folderSize,
  folderNote,
}: {
  usage: ResourceUsage;
  folder: string | null;
  folderSize: FolderSizeState | null;
  folderNote: string | null;
}) {
  const folderDisk = diskFor(folder, usage.disks);
  const folderDiskShown = folderDisk ? formatDisk(folderDisk) : null;
  const folderShown =
    folderSize?.status === "done" ? formatFolderSize(folderSize.size) : null;
  return (
    <>
      {folderDisk && folderDiskShown ? (
        <Meter
          icon={HardDriveIcon}
          title={`Disk ${folderDisk.mountPoint}`}
          value={`${folderDiskShown.percent}%`}
          detail={`${folderDiskShown.used} of ${folderDiskShown.total} in use`}
          percent={folderDiskShown.percent}
          level={folderDiskShown.level}
        />
      ) : null}
      {folder ? (
        <div className="flex items-start gap-2 rounded-lg bg-muted/60 px-2.5 py-2">
          <HugeiconsIcon icon={Folder01Icon} size={13} strokeWidth={1.8} className="mt-0.5 shrink-0 text-muted-foreground" />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex items-center gap-2">
              <span className="truncate font-medium" title={folder}>{baseName(folder)}</span>
              <span className="ml-auto shrink-0 font-semibold tabular-nums">
                {folderShown?.size ??
                  (folderSize?.status === "failed" ? "—" : "Counting…")}
              </span>
            </div>
            <span className="text-[10px] text-muted-foreground">
              {folderShown?.detail ??
                (folderSize?.status === "failed"
                  ? "This folder can't be read"
                  : "The folder open in the explorer")}
            </span>
          </div>
        </div>
      ) : folderNote ? (
        <span className="text-[10px] text-muted-foreground">{folderNote}</span>
      ) : null}
      {usage.disks.length > 1 || (usage.disks.length === 1 && !folderDisk) ? (
        <div className="flex flex-col gap-2">
          <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
            All disks
          </span>
          {usage.disks.map((disk) => {
            const d = formatDisk(disk);
            return (
              <DiskRow
                key={`${disk.name}@${disk.mountPoint}`}
                mount={disk.mountPoint}
                percent={d.percent}
                level={d.level}
                detail={`${d.used} / ${d.total}`}
              />
            );
          })}
        </div>
      ) : null}
    </>
  );
}

/** The figures, without the polling, so a test can render them. */
export function ResourceUsageView({
  usage,
  folder = null,
  folderSize = null,
  folderNote = null,
  compact = false,
  open,
  onOpenChange,
}: {
  usage: ResourceUsage;
  /** The folder the explorer is on, when its storage can be read here. */
  folder?: string | null;
  folderSize?: FolderSizeState | null;
  /** Why the folder's storage isn't shown (an SSH workspace). */
  folderNote?: string | null;
  /** A phone: the icon only, the figures stay in the card. */
  compact?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const shown = formatResourceUsage(usage);
  const remote = isRemoteRuntime();
  const folderDisk = diskFor(folder, usage.disks);
  // The status bar names the explorer folder's disk, else the largest one.
  const barDisk = folderDisk ?? usage.disks[0] ?? null;
  const barShown = barDisk ? formatDisk(barDisk) : null;
  return (
    <Tooltip open={open} onOpenChange={onOpenChange}>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-testid="resource-usage"
          onClick={(event) => {
            if (!onOpenChange || !isCoarsePointer()) return;
            event.preventDefault();
            onOpenChange(!open);
          }}
          className="flex shrink-0 cursor-default items-center gap-2 tabular-nums text-muted-foreground"
        >
          <HugeiconsIcon icon={DashboardSpeed01Icon} size={12} strokeWidth={2} />
          {compact ? null : (
            <>
              <span className={cn(shown.cpu.level === "busy" && BUSY_TEXT)}>
                {shown.cpu.label}
              </span>
              <span className={cn(shown.memory.level === "busy" && BUSY_TEXT)}>
                {shown.memory.label}
              </span>
              {barShown ? (
                <span className={cn(barShown.level === "busy" && BUSY_TEXT)}>
                  {barShown.label}
                </span>
              ) : null}
            </>
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent
        side="top"
        align="end"
        sideOffset={8}
        className="block w-72 max-w-none rounded-xl border border-border bg-popover p-0 text-popover-foreground shadow-lg"
      >
        <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
          <span className="flex size-6 items-center justify-center rounded-md bg-muted">
            <HugeiconsIcon icon={ServerStack01Icon} size={13} strokeWidth={1.8} />
          </span>
          <div className="flex min-w-0 flex-col">
            <span className="truncate text-[12px] font-semibold">
              {shown.host ?? (remote ? "Host" : "This machine")}
            </span>
            <span className="text-[10px] text-muted-foreground">
              {remote ? "The host Terax runs on" : "Resource usage"}
            </span>
          </div>
          <span className="ml-auto flex items-center gap-1 text-[10px] text-muted-foreground">
            <span className="size-1.5 animate-pulse rounded-full bg-emerald-500" />
            Live
          </span>
        </div>
        <div className="flex flex-col gap-3 px-3 py-3 text-[11px]">
          <Meter
            icon={CpuIcon}
            title="CPU"
            value={`${shown.cpu.percent}%`}
            detail={`Across ${shown.cpu.cores}`}
            percent={shown.cpu.percent}
            level={shown.cpu.level}
          />
          <Meter
            icon={ComputerTerminal01Icon}
            title="Memory"
            value={`${shown.memory.percent}%`}
            detail={`${shown.memory.used} of ${shown.memory.total} in use`}
            percent={shown.memory.percent}
            level={shown.memory.level}
          />
          <div className={cn("grid gap-2", shown.load ? "grid-cols-2" : "grid-cols-1")}>
            <Stat label="Terax" value={shown.terax} hint="App, shells, jobs" />
            {shown.load ? (
              <Stat label="Load" value={shown.load} hint="1-minute average" />
            ) : null}
          </div>
          <StorageSection
            usage={usage}
            folder={folder}
            folderSize={folderSize}
            folderNote={folderNote}
          />
        </div>
      </TooltipContent>
    </Tooltip>
  );
}

/**
 * Host CPU and memory in the status bar. On `/app` the reading comes through
 * the relay, so it is the host's, not the browser's. It polls only while the
 * window is visible, and hides itself when the host cannot report.
 */
export function ResourceUsagePill({ compact = false }: { compact?: boolean }) {
  const [usage, setUsage] = useState<ResourceUsage | null>(null);
  const [open, setOpen] = useState(false);
  const explorerFolder = useExplorerFolder((s) => s.folder);
  const envKind = useWorkspaceEnvStore((s) => s.env.kind);
  // An SSH or WSL workspace's paths aren't on the host's disks as listed.
  const folder = envKind === "local" ? explorerFolder : null;
  const folderNote =
    explorerFolder && envKind !== "local"
      ? `Folder storage is shown for local workspaces, not ${envKind.toUpperCase()}.`
      : null;
  const [folderSize, setFolderSize] = useState<FolderSizeState | null>(null);

  // A folder is counted when the card opens, never on the poll: a big tree
  // takes seconds to walk. Recent counts are reused (`readFolderSize`).
  useEffect(() => {
    if (!open || !folder) return;
    let cancelled = false;
    setFolderSize(cachedFolderSize(folder) ?? { status: "counting" });
    readFolderSize(folder).then(
      (size) => {
        if (!cancelled) setFolderSize({ status: "done", size });
      },
      () => {
        if (!cancelled) setFolderSize({ status: "failed" });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [open, folder]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      timer = undefined;
      if (document.visibilityState === "visible") {
        try {
          const next = await invoke<ResourceUsage>("sys_resource_usage");
          if (!cancelled) setUsage(next);
        } catch {
          if (!cancelled) setUsage(null);
        }
      }
      if (!cancelled) timer = setTimeout(read, RESOURCE_POLL_MS);
    };
    const onVisible = () => {
      if (document.visibilityState !== "visible" || cancelled) return;
      if (timer !== undefined) clearTimeout(timer);
      void read();
    };
    void read();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  return usage ? (
    <ResourceUsageView
      usage={usage}
      folder={folder}
      folderSize={folderSize}
      folderNote={folderNote}
      compact={compact}
      open={open}
      onOpenChange={setOpen}
    />
  ) : null;
}

/** How long a folder's count is reused before the card counts it again. */
const FOLDER_SIZE_TTL_MS = 60_000;
const folderSizes = new Map<string, { at: number; size: FolderSize }>();
const folderSizesInFlight = new Map<string, Promise<FolderSize>>();

function cachedFolderSize(path: string): FolderSizeState | null {
  const hit = folderSizes.get(path);
  return hit ? { status: "done", size: hit.size } : null;
}

/** One walk per folder at a time, reused for a minute. */
function readFolderSize(path: string): Promise<FolderSize> {
  const hit = folderSizes.get(path);
  if (hit && Date.now() - hit.at < FOLDER_SIZE_TTL_MS) return Promise.resolve(hit.size);
  const running = folderSizesInFlight.get(path);
  if (running) return running;
  const next = invoke<FolderSize>("sys_folder_size", { path })
    .then((size) => {
      folderSizes.set(path, { at: Date.now(), size });
      return size;
    })
    .finally(() => folderSizesInFlight.delete(path));
  folderSizesInFlight.set(path, next);
  return next;
}
