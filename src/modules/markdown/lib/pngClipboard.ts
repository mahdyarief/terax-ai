import { toast } from "sonner";

/**
 * Thin PNG clipboard and download helpers, shared by Mermaid diagrams and
 * tables. Desktop path: `navigator.clipboard.write` with a `ClipboardItem`
 * (the Tauri origin is a secure context). If a webview refuses it, the plan
 * says to stop and ask before adding the Tauri clipboard plugin's image
 * write (capability `clipboard-manager:allow-write-image`, tauri
 * `image-png` feature) — so this module deliberately does not try that
 * path on its own. A browser on `/app` uses the same Clipboard API call on
 * the phone itself; an image is never routed through the host relay, which
 * would put it on the host's clipboard instead.
 */

export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Could not create a PNG image"));
    }, "image/png");
  });
}

/**
 * Puts a PNG on the clipboard. Returns "clipboard" on success. Throws with
 * a message the caller can show when no clipboard path exists (for example
 * plain HTTP, where the Clipboard API is missing), so the caller can offer
 * a download instead.
 */
export async function writePngClipboard(blob: Blob): Promise<"clipboard"> {
  const clipboard = navigator.clipboard as
    | Clipboard
    | undefined;
  if (!clipboard?.write || typeof ClipboardItem === "undefined") {
    throw new Error("Clipboard image copy is not available here");
  }
  await clipboard.write([new ClipboardItem({ "image/png": blob })]);
  return "clipboard";
}

/** Saves a blob through the browser's own download (`<a download>`). */
export function downloadBlob(
  blob: Blob,
  filename: string,
): void {
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function downloadText(
  text: string,
  filename: string,
  mime = "text/plain;charset=utf-8",
): void {
  downloadBlob(new Blob([text], { type: mime }), filename);
}

/** Toast helpers with the wording the plan asks for. */
export function toastCopiedAsPng(): void {
  toast.success("Copied as PNG");
}

export function toastCopyFailed(error: unknown): void {
  toast.error("Copy failed", {
    description: error instanceof Error ? error.message : String(error),
  });
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
