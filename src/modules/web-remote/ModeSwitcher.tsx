import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { leaveToMonitor, MONITOR_URL } from "./leaveToMonitor";

export { MONITOR_URL };

/**
 * In the browser, the full app and the monitor are two views of the same
 * host. This switches to the monitor after handing this page's spaces to the
 * host's main window; the monitor links back to `/app/`, which takes them
 * back.
 */
export function ModeSwitcher() {
  return (
    <div
      role="group"
      aria-label="View"
      className="flex shrink-0 items-center rounded-full bg-muted/60 p-0.5 text-[11px]"
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <a
            href={MONITOR_URL}
            onClick={(event) => {
              // A new tab or window leaves this page, and its tabs, alone.
              if (event.metaKey || event.ctrlKey || event.shiftKey) return;
              event.preventDefault();
              void leaveToMonitor();
            }}
            className="rounded-full px-2 py-0.5 text-muted-foreground hover:bg-background hover:text-foreground"
          >
            Monitor
          </a>
        </TooltipTrigger>
        <TooltipContent side="top" className="text-[11px]">
          The light view of this machine's terminals, for phones.
        </TooltipContent>
      </Tooltip>
      <span
        aria-current="page"
        className="rounded-full bg-background px-2 py-0.5 font-medium text-foreground shadow-xs"
      >
        App
      </span>
    </div>
  );
}
