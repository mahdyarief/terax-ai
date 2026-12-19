import { DIAGRAM_TOO_LARGE_MESSAGE, pngSize, standaloneSvg } from "./mermaidExport";
import { canvasToPngBlob, downloadBlob } from "./pngClipboard";

export async function svgToPngBlob(svg: string): Promise<Blob> {
  const parser = new DOMParser();
  const doc = parser.parseFromString(svg, "image/svg+xml");
  const root = doc.documentElement;
  const vb = root.getAttribute("viewBox")?.split(/\s+/).map(Number);
  const width = Number(root.getAttribute("width")) || (vb && vb[2]) || 800;
  const height = Number(root.getAttribute("height")) || (vb && vb[3]) || 600;
  const size = pngSize({ width, height });
  if (!size.ok) throw new Error(DIAGRAM_TOO_LARGE_MESSAGE);

  const src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(standaloneSvg(svg));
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
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--background").trim() || "#ffffff";
  // fallback to white when var not resolved
  if (!ctx.fillStyle) ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, size.width, size.height);
  ctx.drawImage(img, 0, 0, size.width, size.height);
  return canvasToPngBlob(canvas);
}

export async function copySvgToClipboard(svg: string): Promise<void> {
  await navigator.clipboard.writeText(standaloneSvg(svg));
}

export async function copyMermaidPng(svg: string): Promise<void> {
  const blob = await svgToPngBlob(svg);
  await navigator.clipboard.write([
    new ClipboardItem({ "image/png": blob }),
  ]);
}

export async function downloadMermaidPng(svg: string, name = "diagram.png"): Promise<void> {
  const blob = await svgToPngBlob(svg);
  downloadBlob(blob, name);
}
