import {
  DIAGRAM_TOO_LARGE_MESSAGE,
  pngSize,
  standaloneSvg,
} from "./mermaidExport";
import {
  canvasToPngBlob,
  downloadBlob,
  writePngClipboard,
} from "./pngClipboard";
import { writeClipboardText } from "@/core/textClipboard";

let pngRenderSeq = 0;

function themeBackground(): string {
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue("--background")
    .trim();
  return (
    value ||
    (document.documentElement.classList.contains("dark") ? "#141414" : "#ffffff")
  );
}

async function renderForPng(code: string): Promise<string> {
  const mod = await import("mermaid");
  const mermaid = (mod as { default?: any }).default ?? mod;
  const dark = document.documentElement.classList.contains("dark");
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    theme: dark ? "dark" : "default",
    htmlLabels: false,
    flowchart: { htmlLabels: false },
  } as any);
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

export async function rasterizeSvgToPng(
  svg: string,
  background: string,
): Promise<Blob> {
  const parser = new DOMParser();
  const doc = parser.parseFromString(svg, "image/svg+xml");
  const root = doc.documentElement;
  const vb = root.getAttribute("viewBox")?.split(/\s+/).map(Number);
  const width = Number(root.getAttribute("width")) || (vb && vb[2]) || 800;
  const height = Number(root.getAttribute("height")) || (vb && vb[3]) || 600;
  const size = pngSize({ width, height });
  if (!size.ok) throw new Error(DIAGRAM_TOO_LARGE_MESSAGE);
  const markup = standaloneSvg(svg);
  const url = URL.createObjectURL(
    new Blob([markup], { type: "image/svg+xml" }),
  );
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("Could not load the diagram image"));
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

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function copySvgToClipboard(svg: string): Promise<void> {
  const text = standaloneSvg(svg);
  await writeClipboardText(text);
  try {
    if (
      typeof ClipboardItem !== "undefined" &&
      navigator.clipboard?.write &&
      (ClipboardItem as any).supports?.("image/svg+xml")
    ) {
      await navigator.clipboard.write([
        new ClipboardItem({
          "image/svg+xml": new Blob([text], { type: "image/svg+xml" }),
        } as any),
      ]);
    }
  } catch {
    // The text copy above already succeeded.
  }
}

export async function copyMermaidPng(code: string): Promise<Blob> {
  const pngSvg = await renderForPng(code);
  const blob = await rasterizeSvgToPng(pngSvg, themeBackground());
  await writePngClipboard(blob);
  return blob;
}

export async function downloadMermaidPng(code: string): Promise<void> {
  const pngSvg = await renderForPng(code);
  const blob = await rasterizeSvgToPng(pngSvg, themeBackground());
  downloadBlob(blob, "diagram.png");
}

export async function copyMermaidPngWithFallback(code: string): Promise<
  "copied" | "downloaded"
> {
  const pngSvg = await renderForPng(code);
  const blob = await rasterizeSvgToPng(pngSvg, themeBackground());
  try {
    await writePngClipboard(blob);
    return "copied";
  } catch {
    downloadBlob(blob, "diagram.png");
    return "downloaded";
  }
}
