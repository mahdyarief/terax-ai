import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { isRemoteRuntime } from "@/lib/remoteRuntime";
import { cn } from "@/lib/utils";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import {
  formatResourceUsage,
  type ResourceUsage,
} from "./lib/resourceUsage";

/** How often a visible window reads the host's resources. */
export const RESOURCE_POLL_MS = 3000;

/** The figures, without the polling, so a test can render them. */
export function ResourceUsageView({ usage }: { usage: ResourceUsage }) {
  const shown = formatResourceUsage(usage);
  const where = isRemoteRuntime() ? "the host Terax runs on" : "this machine";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          data-testid="resource-usage"
          className="flex shrink-0 cursor-default items-center gap-2 tabular-nums text-muted-foreground"
        >
          <span className={cn(shown.cpu.busy && "text-amber-600 dark:text-amber-400")}>
            {shown.cpu.label}
          </span>
          <span
            className={cn(shown.memory.busy && "text-amber-600 dark:text-amber-400")}
          >
            {shown.memory.label}
          </span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" className="text-[11px] leading-relaxed">
        <div className="font-medium">Resources of {where}</div>
        <div>{shown.cpu.label} across all cores</div>
        <div>RAM {shown.memory.detail}</div>
        <div>{shown.terax} (the app, its shells and their jobs)</div>
        {shown.load ? <div>{shown.load} (one minute)</div> : null}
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
