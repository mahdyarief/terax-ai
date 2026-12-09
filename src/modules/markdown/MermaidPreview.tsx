import { ZoomControls } from "@/components/ZoomControls";
import { useZoomPan } from "@/lib/useZoomPan";
import { svgNaturalSize } from "@/lib/zoomPan";
import { useEffect, useId, useMemo, useReducer, useRef, useState } from "react";
import {
  applyMermaidResult,
  initialMermaidPreview,
  type MermaidRenderResult,
} from "./lib/mermaidPreview";
import { loadMermaid } from "./MermaidBlock";

/** The diagram's padding (p-6, pt-12 under the view switch) on each axis. */
const INSET = { width: 48, height: 72 };

function isDark(): boolean {
  return document.documentElement.classList.contains("dark");
}

/** Follows the app's light/dark switch, so the diagram is redrawn to match. */
function useDarkMode(): boolean {
  const [dark, setDark] = useState(isDark);
  useEffect(() => {
    const observer = new MutationObserver(() => setDark(isDark()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    return () => observer.disconnect();
  }, []);
  return dark;
}

/**
 * Renders a whole `.mmd` / `.mermaid` file as one diagram, from the live
 * editor buffer. Mermaid runs in strict mode, which sanitizes labels and
 * disables click handlers, as for diagrams inside Markdown. Zooms like an
 * image: Ctrl+scroll, pinch, the buttons, a double-click.
 */
export function MermaidPreview({ code }: { code: string }) {
  const baseId = `terax-mermaid-file-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const dark = useDarkMode();
  const [state, dispatch] = useReducer(
    applyMermaidResult,
    initialMermaidPreview,
  );
  // Each render gets its own scratch id, so a slow render that is overtaken
  // by a newer one never collides with it in the DOM.
  const seq = useRef(0);
  const natural = useMemo(
    () => (state.svg ? svgNaturalSize(state.svg) : null),
    [state.svg],
  );
  // A diagram that keeps its size while being edited keeps the user's zoom.
  const zoom = useZoomPan(
    natural,
    natural ? `${natural.width}x${natural.height}` : null,
    INSET,
  );

  useEffect(() => {
    if (!code.trim()) {
      dispatch({ kind: "empty" });
      return;
    }
    let alive = true;
    const id = `${baseId}-${++seq.current}`;
    void (async () => {
      let result: MermaidRenderResult;
      try {
        const mermaid = await loadMermaid();
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          suppressErrorRendering: true,
          theme: dark ? "dark" : "default",
        });
        const { svg } = await mermaid.render(id, code);
        result = { kind: "ok", svg };
      } catch (error) {
        // A failed render can leave its scratch element behind.
        document.getElementById(id)?.remove();
        document.getElementById(`d${id}`)?.remove();
        result = {
          kind: "error",
          message: error instanceof Error ? error.message : String(error),
        };
      }
      if (alive) dispatch(result);
    })();
    return () => {
      alive = false;
    };
  }, [code, dark, baseId]);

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
        {state.error && (
          <div
            role="alert"
            // Opaque instead of a backdrop blur: a blur promotes a compositing
            // layer (see compositingBudget.test.ts).
            className="sticky top-0 left-0 z-10 border-b border-destructive/30 bg-[color-mix(in_srgb,var(--destructive)_10%,var(--background))] px-4 py-1.5 pe-40 text-[11.5px] text-destructive"
          >
            Diagram could not be rendered: {state.error}
            {state.svg && (
              <span className="text-muted-foreground">
                {" "}
                · showing the last version that rendered
              </span>
            )}
          </div>
        )}
        {state.svg ? (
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
              dangerouslySetInnerHTML={{ __html: state.svg }}
            />
          </div>
        ) : (
          !state.error && (
            <p className="p-6 pt-12 text-center text-xs text-muted-foreground">
              {state.loading ? "Rendering diagram…" : "Empty diagram"}
            </p>
          )
        )}
      </div>
      {state.svg && natural ? (
        <ZoomControls
          zoom={zoom}
          className="absolute right-3 bottom-3 z-10 rounded-md border border-border bg-popover text-xs shadow-sm"
        />
      ) : null}
    </div>
  );
}
