---
title: Browser terminals flashed black because the WebGL canvas was desynchronized
author: Mahdy
date: 2026-12-07
branch: dydev
id: l-bb06fd6b
scope: repo
status: active
src: agent
touches:
  - "src/modules/terminal/ghostty/webgl/WebGlCellRenderer.ts#WEBGL_CONTEXT_ATTRIBUTES"
  - src/web/terminal/RemoteTerminal.tsx
---

## Decided
- `WebGlCellRenderer` creates its context without `desynchronized` (`WEBGL_CONTEXT_ATTRIBUTES`). Chrome's guide to the hint (developer.chrome.com/blog/desynchronized) says the display controller can read a desynchronized WebGL canvas while Chrome has cleared it between frames, so it flickers unless `preserveDrawingBuffer` is true, and also when the page clears the canvas itself. The renderer did both (`preserveDrawingBuffer: false`, a full `gl.clear` every frame). Only the browser runtime uses WebGL (`selection.ts` forces it under `isRemoteRuntime()`), which is why the desktop app (WebGPU) never flickered.
- Kept `preserveDrawingBuffer: false`: composited normally the canvas is double-buffered, and the full redraw each frame is correct.

## Tried and ruled out (headless Chromium + SwiftShader, CDP screencast and canvas instrumentation)
- Draws or clears outside requestAnimationFrame: 0 in /app and /monitor.
- Canvas width/height reassigned during output: 0 while streaming.
- WebGL context loss: 0 events.
- Synchronized output split across writes (`\e[?2026h\e[2J`, 30 ms pause, frame, `\e[?2026l`): 0 blank frames in /app and /monitor.

## Watch out
- Headless SwiftShader has no low-latency scan-out path, so it cannot reproduce this flicker: blank-frame counts were 0 before and after the fix. Check on a real GPU (Android Chrome, desktop Chrome) after touching the context attributes.
- `/monitor`'s `paint` in `RemoteTerminal.tsx` never calls `model.deferPresentation()`, unlike `WebGlTerminalSurface.renderFrame`: a frame scheduled before a DEC 2026 transaction starts can paint mid-transaction. Not observed in measurement, not changed.
