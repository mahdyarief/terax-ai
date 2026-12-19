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

let pngRenderSeq = 0;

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

export async function svgToPngBlob(svg: string): Promise<Blob> {
  const parser = new DOMParser();
  const doc = parser.parseFromString(svg, "image/svg+xml");
  const root = doc.documentElement;
  const vb = root.getAttribute("viewBox")?.split(/\s+/).map(Number);
  const width = Number(root.getAttribute("width")) || (vb && vb[2]) || 800;
  const height = Number(root.getAttribute("height")) || (vb && vb[3]) || 600;
  const size = pngSize({ width, height });
  if (!size.ok) throw new Error(DIAGRAM_TOO_LARGE_MESSAGE);

  const src =
    "data:image/svg+xml;charset=utf-8," +
    encodeURIComponent(standaloneSvg(svg));
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("Could not render SVG"));
    img.src = src;
  });
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not create canvas");
  const bg =
    getComputedStyle(document.documentElement)
      .getPropertyValue("--background")
      .trim() ||
    (document.documentElement.classList.contains("dark")
      ? "#141414"
      : "#ffffff");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, size.width, size.height);
  ctx.drawImage(img, 0, 0, size.width, size.height);
  return canvasToPngBlob(canvas);
}

export async function copySvgToClipboard(svg: string): Promise<void> {
  await navigator.clipboard.writeText(standaloneSvg(svg));
}

export async function copyMermaidPng(code: string): Promise<void> {
  const svg = await renderForPng(code);
  const blob = await svgToPngBlob(svg);
  await writePngClipboard(blob);
}

export async function downloadMermaidPng(code: string): Promise<void> {
  const svg = await renderForPng(code);
  const blob = await svgToPngBlob(svg);
  downloadBlob(blob, "diagram.png");
}
