import { writeClipboardText } from "@/lib/clipboard";
import { svgNaturalSize, type Size } from "@/lib/zoomPan";
import { Copy01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useCallback, useRef, useState } from "react";
import { toast } from "sonner";
import { loadMermaid } from "../loadMermaid";
import {
  DIAGRAM_TOO_LARGE_MESSAGE,
  pngSize,
  standaloneSvg,
} from "./mermaidExport";
import {
  canvasToPngBlob,
  downloadBlob,
  errorText,
  toastCopiedAsPng,
  toastCopyFailed,
  writePngClipboard,
} from "./pngClipboard";

let pngRenderSeq = 0;

/** The current theme's background colour, for the PNG's opaque backing. */
function themeBackground(): string {
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue("--background")
    .trim();
  return (
    value ||
    (document.documentElement.classList.contains("dark")
      ? "#141414"
      : "#ffffff")
  );
}

/**
 * Renders the diagram again without HTML labels, for rasterizing. Mermaid's
 * default foreignObject labels taint a canvas (WebKit then refuses
 * `toBlob`), so the PNG needs this second, label-as-SVG render. The
 * on-screen diagram keeps its normal render. The scratch id is unique and
 * cleaned up on failure, like every other render here.
 */
async function renderForPng(code: string): Promise<string> {
  const mermaid = await loadMermaid();
  const dark = document.documentElement.classList.contains("dark");
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    theme: dark ? "dark" : "default",
    htmlLabels: false,
    flowchart: { htmlLabels: false },
  } as Parameters<typeof mermaid.initialize>[0]);
  const id = `terax-mermaid-png-${++pngRenderSeq}`;
  try {
    const { svg } = await mermaid.render(id, code);
    return svg;
  } catch (error) {
    document.getElementById(id)?.remove();
    document.getElementById(`d${id}`)?.remove();
    throw error;
  }
}

/** Rasterizes an SVG string to a PNG blob at twice its natural size. */
export async function rasterizeSvgToPng(
  svg: string,
  background: string,
): Promise<Blob> {
  const natural: Size | null = svgNaturalSize(svg);
  const size = pngSize(natural);
  if (!size.ok) throw new Error(DIAGRAM_TOO_LARGE_MESSAGE);
  const markup = standaloneSvg(svg);
  const url = URL.createObjectURL(
    new Blob([markup], { type: "image/svg+xml" }),
  );
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () =>
        reject(new Error("Could not load the diagram image"));
      image.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not create a PNG image");
    context.fillStyle = background;
    context.fillRect(0, 0, size.width, size.height);
    context.drawImage(image, 0, 0, size.width, size.height);
    return canvasToPngBlob(canvas);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Copy actions for one diagram, from its Mermaid source. `displaySvg` is
 * the on-screen render (used for Copy SVG); the PNG re-renders without
 * HTML labels as `renderForPng` explains.
 */
export function useMermaidCopy(code: string, displaySvg?: string) {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const run = useCallback(async (task: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await task();
    } catch (error) {
      toastCopyFailed(error);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, []);

  const copySvg = useCallback(() => {
    void run(async () => {
      if (!displaySvg) throw new Error("Diagram is not rendered yet");
      const text = standaloneSvg(displaySvg);
      // text/plain through the app clipboard helper (pastes into Figma,
      // Inkscape, draw.io, an editor).
      await writeClipboardText(text);
      // Additionally image/svg+xml where ClipboardItem supports that type.
      try {
        if (
          typeof ClipboardItem !== "undefined" &&
          navigator.clipboard?.write &&
          ClipboardItem.supports?.("image/svg+xml")
        ) {
          await navigator.clipboard.write([
            new ClipboardItem({
              "image/svg+xml": new Blob([text], { type: "image/svg+xml" }),
            }),
          ]);
        }
      } catch {
        // The text copy above already succeeded.
      }
      toast.success("Copied as SVG");
    });
  }, [displaySvg, run]);

  const copyPng = useCallback(() => {
    void run(async () => {
      const pngSvg = await renderForPng(code);
      const blob = await rasterizeSvgToPng(pngSvg, themeBackground());
      try {
        await writePngClipboard(blob);
        toastCopiedAsPng();
      } catch (error) {
        // No clipboard path here (for example plain HTTP on a phone):
        // offer the PNG as a download instead, and say why.
        downloadBlob(blob, "diagram.png");
        toast("Copied as PNG is not available here — downloaded diagram.png", {
          description: errorText(error),
        });
      }
    });
  }, [code, run]);

  const downloadPng = useCallback(() => {
    void run(async () => {
      const pngSvg = await renderForPng(code);
      const blob = await rasterizeSvgToPng(pngSvg, themeBackground());
      downloadBlob(blob, "diagram.png");
      toast.success("Downloaded diagram.png");
    });
  }, [code, run]);

  return { busy, copySvg, copyPng, downloadPng };
}

export type MermaidCopy = ReturnType<typeof useMermaidCopy>;

/** Copy PNG / Copy SVG buttons, next to `ZoomControls`. */
export function MermaidCopyButtons({
  copyPng,
  copySvg,
  busy,
}: {
  copyPng: () => void;
  copySvg: () => void;
  busy: boolean;
}) {
  const button =
    "flex items-center gap-1 rounded-md border border-border bg-popover px-2 py-1 text-xs shadow-sm text-muted-foreground hover:text-foreground disabled:opacity-50";
  return (
    <span className="flex items-center gap-1">
      <button
        type="button"
        onClick={copyPng}
        disabled={busy}
        title="Copy PNG"
        aria-label="Copy diagram as PNG"
        className={button}
      >
        <HugeiconsIcon icon={Copy01Icon} size={12} />
        PNG
      </button>
      <button
        type="button"
        onClick={copySvg}
        disabled={busy}
        title="Copy SVG"
        aria-label="Copy diagram as SVG"
        className={button}
      >
        <HugeiconsIcon icon={Copy01Icon} size={12} />
        SVG
      </button>
    </span>
  );
}
