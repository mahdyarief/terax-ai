import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { isRemoteRuntime } from "@/lib/remoteRuntime";
import { cn } from "@/lib/utils";
import {
  ComputerTerminal01Icon,
  CpuIcon,
  DashboardSpeed01Icon,
  ServerStack01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import {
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

/** The figures, without the polling, so a test can render them. */
export function ResourceUsageView({ usage }: { usage: ResourceUsage }) {
  const shown = formatResourceUsage(usage);
  const remote = isRemoteRuntime();
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-testid="resource-usage"
          className="flex shrink-0 cursor-default items-center gap-2 tabular-nums text-muted-foreground"
        >
          <HugeiconsIcon icon={DashboardSpeed01Icon} size={12} strokeWidth={2} />
          <span className={cn(shown.cpu.level === "busy" && BUSY_TEXT)}>
            {shown.cpu.label}
          </span>
          <span className={cn(shown.memory.level === "busy" && BUSY_TEXT)}>
            {shown.memory.label}
          </span>
        </span>
      </TooltipTrigger>
      <TooltipContent
        side="top"
        align="end"
        sideOffset={8}
        className="block w-64 max-w-none rounded-xl border border-border bg-popover p-0 text-popover-foreground shadow-lg"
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
export function ResourceUsagePill() {
  const [usage, setUsage] = useState<ResourceUsage | null>(null);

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

  return usage ? <ResourceUsageView usage={usage} /> : null;
}
