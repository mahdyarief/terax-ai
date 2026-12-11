import type { ZoomPan } from "@/lib/useZoomPan";
import { cn } from "@/lib/utils";

/** Zoom out, the current size (click for 100%), zoom in, and Fit. */
export function ZoomControls({
  zoom,
  className,
}: {
  zoom: ZoomPan;
  className?: string;
}) {
  const button = "rounded px-2 py-0.5 transition-colors";
  const idle = "text-muted-foreground hover:text-foreground";
  return (
    <div className={cn("flex shrink-0 items-center gap-0.5", className)}>
      <button
        type="button"
        onClick={zoom.zoomOut}
        title="Zoom out (Ctrl+scroll or pinch)"
        aria-label="Zoom out"
        className={cn(button, idle)}
      >
        −
      </button>
      <button
        type="button"
        onClick={zoom.actual}
        title="Show at actual size"
        className={cn(
          button,
          "min-w-12 tabular-nums",
          !zoom.fitted && zoom.scale === 1 ? "bg-accent text-foreground" : idle,
        )}
      >
        {`${Math.round(zoom.scale * 100)}%`}
      </button>
      <button
        type="button"
        onClick={zoom.zoomIn}
        title="Zoom in (Ctrl+scroll or pinch)"
        aria-label="Zoom in"
        className={cn(button, idle)}
      >
        +
      </button>
      <button
        type="button"
        onClick={zoom.fit}
        title="Fit to the pane"
        aria-pressed={zoom.fitted}
        className={cn(button, zoom.fitted ? "bg-accent text-foreground" : idle)}
      >
        Fit
      </button>
    </div>
  );
}
