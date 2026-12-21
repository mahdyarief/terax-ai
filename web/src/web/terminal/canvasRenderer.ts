import type { AdaptedGhosttyTerminalModel } from "@/features/terminal/ghostty/AdaptedGhosttyTerminalModel";
import type { WebGlRendererProfile } from "@/features/terminal/ghostty/webgl/WebGlCellRenderer";
import { CellFlags } from "@terax/ghostty-core/protocol";

// Keep the same Ghostty model and event stream when the client has no WebGL2.
export function createCanvasRenderer(host: HTMLElement) {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("Neither WebGL2 nor Canvas 2D is available");
  canvas.className = "block";
  host.prepend(canvas);
  return {
    dispose: () => canvas.remove(),
    paint(model: AdaptedGhosttyTerminalModel, profile: WebGlRendererProfile) {
      const { metrics, scale, theme } = profile;
      const {
        deviceCellWidth: w,
        deviceCellHeight: h,
        deviceBaseline,
        font,
      } = metrics;
      const width = model.cols * w;
      const height = model.rows * h;
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        canvas.style.width = `${width / scale}px`;
        canvas.style.height = `${height / scale}px`;
      }
      const cells = model.renderCells();
      ctx.font = `${font.weight} ${font.size * scale}px ${font.family}`;
      for (let row = 0; row < model.rows; row++) {
        for (let col = 0; col < model.cols; col++) {
          const i = row * model.cols + col;
          const span = cells.width(i);
          if (!span) continue;
          const flags = cells.flags(i);
          const inverse = flags & CellFlags.INVERSE;
          const bg = inverse ? cells.foreground(i) : cells.background(i);
          ctx.fillStyle = `rgb(${bg.join(" ")})`;
          ctx.fillRect(col * w, row * h, span * w, h);
          const cp = cells.codepoint(i);
          if (!cp || cp === 32 || flags & CellFlags.INVISIBLE) continue;
          const fg = inverse ? cells.background(i) : cells.foreground(i);
          ctx.fillStyle = `rgb(${fg.join(" ")})`;
          const text = cells.graphemeLength(i)
            ? model.grapheme(row, col)
            : String.fromCodePoint(cp);
          ctx.fillText(text, col * w, row * h + deviceBaseline, span * w);
        }
      }
      const cursor = model.cursor();
      if (cursor.visible && model.scrollPosition().offset === 0) {
        ctx.strokeStyle = `rgb(${theme.cursor.join(" ")})`;
        ctx.strokeRect(cursor.x * w + 0.5, cursor.y * h + 0.5, w - 1, h - 1);
      }
    },
  };
}
