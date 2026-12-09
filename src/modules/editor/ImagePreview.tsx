import { ZoomControls } from "@/components/ZoomControls";
import { useZoomPan } from "@/lib/useZoomPan";
import { cn } from "@/lib/utils";
import { useState } from "react";

type Props = {
  src: string;
  /** File name for the alt text and tooltip. */
  name: string;
  /** Formatted file size, shown next to the pixel dimensions. */
  sizeLabel?: string;
  /** Keep the toolbar clear of the Rendered / Source switch drawn over it. */
  reserveToggleSpace?: boolean;
};

const CHECKERBOARD = {
  backgroundImage:
    "conic-gradient(var(--muted) 0.25turn, transparent 0.25turn 0.5turn, var(--muted) 0.5turn 0.75turn, transparent 0.75turn)",
  backgroundSize: "20px 20px",
} as const;

/** File name from a path with either separator (Windows paths use `\`). */
export function fileNameOf(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** The viewport's padding on each axis, kept out of the fitted size. */
const INSET = { width: 32, height: 32 };

/**
 * An image with its pixel size, zoom (Ctrl+scroll, pinch, the buttons; a
 * double-click toggles fit and 100%) and a transparency grid that can be
 * turned off (a grid behind an opaque photo is only noise).
 */
export function ImagePreview({
  src,
  name,
  sizeLabel,
  reserveToggleSpace,
}: Props) {
  const [grid, setGrid] = useState(true);
  const [loaded, setLoaded] = useState<{
    src: string;
    width: number;
    height: number;
  } | null>(null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  const dims = loaded?.src === src ? loaded : null;
  // shortcut: an SVG with no size of its own reports 0 × 0; it is then drawn
  // at 300 × 150, the browser's default for a replaced element.
  const zoom = useZoomPan(
    dims ? { width: dims.width || 300, height: dims.height || 150 } : null,
    name,
    INSET,
  );
  const failed = failedSrc === src;
  const meta = [
    dims && dims.width > 0 ? `${dims.width} × ${dims.height} px` : null,
    sizeLabel,
  ].filter(Boolean);

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-background">
      <div
        className={cn(
          "flex shrink-0 items-center justify-between gap-3 border-b border-border py-1.5 pl-3 text-xs text-muted-foreground",
          reserveToggleSpace ? "min-h-12 pr-44" : "pr-3",
        )}
      >
        <span className="min-w-0 truncate" title={name}>
          {meta.length > 0 ? meta.join(" · ") : name}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          <ZoomControls zoom={zoom} />
          <span className="mx-1 h-4 w-px bg-border" aria-hidden />
          <ToolbarButton
            active={grid}
            onClick={() => setGrid((value) => !value)}
            label="Grid"
            title="Show a grid behind transparent areas"
          />
        </div>
      </div>
      <div
        ref={zoom.viewportRef}
        className="min-h-0 flex-1 overflow-auto"
        // A pinch zooms the image, not the page.
        style={{ touchAction: "pan-x pan-y" }}
        onDoubleClick={(event) =>
          zoom.toggle({ x: event.clientX, y: event.clientY })
        }
      >
        <div className="flex min-h-full w-max min-w-full items-center justify-center p-4">
          {failed ? (
            <p role="alert" className="text-xs text-muted-foreground">
              This image could not be displayed.
            </p>
          ) : (
            <div
              ref={zoom.contentRef}
              className="shrink-0"
              style={zoom.size ?? { visibility: "hidden" }}
            >
              <img
                src={src}
                decoding="async"
                draggable={false}
                alt={name}
                onLoad={(event) =>
                  setLoaded({
                    src,
                    width: event.currentTarget.naturalWidth,
                    height: event.currentTarget.naturalHeight,
                  })
                }
                onError={() => setFailedSrc(src)}
                className={cn(
                  "max-w-none rounded-md border border-border shadow-sm",
                  zoom.size && "size-full",
                )}
                style={grid ? CHECKERBOARD : undefined}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function ToolbarButton({
  active,
  onClick,
  label,
  title,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  title: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-pressed={active}
      className={cn(
        "rounded px-2 py-0.5 transition-colors",
        active
          ? "bg-accent text-foreground"
          : "text-muted-foreground hover:text-foreground",
      )}
    >
      {label}
    </button>
  );
}
