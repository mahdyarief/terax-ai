import { ZoomControls } from "@/components/ZoomControls";
import { useZoomPan } from "@/lib/useZoomPan";
import { svgNaturalSize } from "@/lib/zoomPan";
import { useMemo, type ReactNode } from "react";

/** Padding kept out of the fitted size (matches `MermaidPreview`'s inset). */
const INSET = { width: 48, height: 72 };

/**
 * A zoomable Mermaid diagram: scrolling viewport, centered content, and
 * `ZoomControls`. Shared by the `.mmd` file preview and the large viewer
 * opened from a diagram inside Markdown, so both zoom the same way
 * (Ctrl+scroll, pinch, buttons, Fit, double-click).
 *
 * `resetKey` refits when the diagram's identity changes; pass something
 * stable while the same diagram is edited in place.
 */
export function MermaidCanvas({
  svg,
  resetKey,
  topSlot,
  children,
}: {
  svg: string;
  resetKey?: unknown;
  /** Shown above the diagram inside the viewport (an error banner, say). */
  topSlot?: ReactNode;
  /** Extra controls beside `ZoomControls`, bottom right. */
  children?: ReactNode;
}) {
  const natural = useMemo(() => svgNaturalSize(svg), [svg]);
  const key = resetKey ?? (natural ? `${natural.width}x${natural.height}` : "svg");
  const zoom = useZoomPan(natural, key, INSET);

  return (
    <div className="relative h-full min-h-0">
      <div
        ref={zoom.viewportRef}
        className="terax-visible-scrollbar h-full min-h-0 overflow-auto bg-background"
        // A pinch zooms the diagram, not the page.
        style={{ touchAction: "pan-x pan-y" }}
        onDoubleClick={(event) =>
          zoom.toggle({ x: event.clientX, y: event.clientY })
        }
      >
        {topSlot}
        <div className="flex min-h-full w-max min-w-full items-center justify-center p-6 pt-12">
          <div
            ref={zoom.contentRef}
            className={
              natural
                ? "shrink-0 [&_svg]:size-full! [&_svg]:max-w-none!"
                : "[&_svg]:h-auto [&_svg]:max-w-full"
            }
            style={zoom.size ?? undefined}
            // biome-ignore lint/security/noDangerouslySetInnerHtml: SVG produced by mermaid in strict mode, which sanitizes it.
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        </div>
      </div>
      {natural ? (
        <div className="absolute right-3 bottom-3 z-10 flex items-center gap-1">
          {children}
          <ZoomControls
            zoom={zoom}
            className="rounded-md border border-border bg-popover text-xs shadow-sm"
          />
        </div>
      ) : null}
    </div>
  );
}
