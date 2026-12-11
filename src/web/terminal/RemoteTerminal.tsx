import { NO_TEXT_CONTRAST } from "@/modules/terminal/ghostty/gpu/textContrast";
import {
  measureTerminalFont,
  type TerminalFontMetrics,
} from "@/modules/terminal/ghostty/gpu/terminalVisuals";
import type { AdaptedGhosttyTerminalModel } from "@/modules/terminal/ghostty/AdaptedGhosttyTerminalModel";
import {
  WebGlCellRenderer,
  type WebGlRendererProfile,
} from "@/modules/terminal/ghostty/webgl/WebGlCellRenderer";
import { GhosttyBlocks } from "@/modules/terminal/ghostty/GhosttyBlocks";
import { fitTerminalViewport } from "@/modules/terminal/ghostty/gpu/TerminalFit";
import {
  applyStickyMods,
  encodeRowKey,
  NO_MODS,
  type RowKeyCode,
  type StickyMods,
} from "@/modules/terminal/ghostty/input/namedKey";
import { useEffect, useRef, useState } from "react";
import { sendInput, sendResize } from "../api";
import { RemoteTerminalFeed } from "./feed";
import { encodeKeydown, encodePaste } from "./input";
import { RemoteBlockOverlay } from "./RemoteBlockOverlay";
import { TypingBar } from "./TypingBar";
import {
  WEB_TERMINAL_FONT,
  createRemoteModel,
  fallbackTheme,
  gpuThemeFromRemote,
  loadGhosttyCore,
} from "./model";
import {
  type CursorSpan,
  clampZoom,
  cursorInView,
  fittedScale,
  followCursorScrollLeft,
  type GridSize,
  gridCssSize,
  parseStoredZoom,
  readingScale,
  resizeToSend,
  scrollbackStep,
  viewportCanScroll,
  ZOOM_KEY,
} from "./view";

type Status = "loading" | "live" | "reconnecting" | "closed" | "error";

/**
 * One terminal as the browser sees it: the PTY's replay log in, Ghostty's WASM
 * core and the WebGL renderer out. By default the page never resizes the
 * shell, typing or not: its view is scaled down to readable text, and wider
 * grids scroll sideways and follow the cursor. With Fit on it fits the shell
 * to this screen, as any Terax view does; one shell has one size, so the view
 * in use wins: this page when it is shown or touched, a desktop pane when it
 * takes the focus.
 */
export function RemoteTerminal({
  ptyId,
  blocks = false,
  typing = false,
  canResize = false,
}: {
  ptyId: number;
  blocks?: boolean;
  /** Typing is on: show a keyboard target and the key row. */
  typing?: boolean;
  /** Fit is on and the device holds the input grant: fit the shell to
   * this screen. */
  canResize?: boolean;
}) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const modelRef = useRef<AdaptedGhosttyTerminalModel | null>(null);
  const [mods, setMods] = useState<StickyMods>(NO_MODS);
  const [blockSurface, setBlockSurface] = useState<{
    controller: GhosttyBlocks;
    model: AdaptedGhosttyTerminalModel;
    cellHeight: number;
  } | null>(null);
  const [status, setStatus] = useState<Status>("loading");
  const [message, setMessage] = useState<string | null>(null);
  const [natural, setNatural] = useState({ width: 0, height: 0 });
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(() => {
    try {
      return parseStoredZoom(localStorage.getItem(ZOOM_KEY));
    } catch {
      return 1;
    }
  });
  const [awayFromBottom, setAwayFromBottom] = useState(false);
  const [metrics, setMetrics] = useState<TerminalFontMetrics | null>(null);
  /** Bumped when this page is shown or touched: fit the shell again. */
  const [active, setActive] = useState(0);
  const scaleRef = useRef(1);
  const cellWidthRef = useRef(0);
  const cellHeightRef = useRef(0);
  /** Pixels of a swipe or wheel not yet a whole line of scrollback. */
  const scrollPendingRef = useRef(0);
  const swipeRef = useRef<{ y: number } | null>(null);
  const [scrolledBack, setScrolledBack] = useState(false);
  /** False once the user scrolls the cursor column out of view. */
  const followingRef = useRef(true);
  const lastSentRef = useRef<GridSize | null>(null);
  /** The size this shell had before this page first fitted it. */
  const beforeFitRef = useRef<{ ptyId: number; size: GridSize } | null>(null);
  const fits = canResize;
  const pinchRef = useRef<{ distance: number; zoom: number } | null>(null);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const measure = () =>
      setBox((previous) =>
        previous.width === viewport.clientWidth &&
        previous.height === viewport.clientHeight
          ? previous
          : { width: viewport.clientWidth, height: viewport.clientHeight },
      );
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    measure();
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(ZOOM_KEY, String(zoom));
    } catch {
      // Private mode or storage full: the zoom just isn't remembered.
    }
  }, [zoom]);

  // The view in use wins: being shown, focused or touched again takes the
  // shell back from whichever view resized it last (a desktop pane's focus
  // does the same there). A repeat of the shell's own size sends nothing.
  useEffect(() => {
    if (!fits) return;
    const wake = () => {
      if (document.visibilityState === "visible") setActive((n) => n + 1);
    };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    return () => {
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
    };
  }, [fits]);

  // One resize per real size change, debounced through a rotation or the
  // keyboard sliding in. Only this page's viewport and activity drive it;
  // the replay's resize events (ours echoed, or another view's) never do, or
  // two views would answer each other's resizes forever.
  useEffect(() => {
    if (!fits || !metrics || !box.width || !box.height) return;
    // `active` changed: whatever was sent before may have been undone since.
    void active;
    lastSentRef.current = null;
    const timer = setTimeout(() => {
      const model = modelRef.current;
      const next = resizeToSend(
        fitTerminalViewport(box.width, box.height, metrics),
        lastSentRef.current,
        model ? { cols: model.cols, rows: model.rows } : null,
      );
      if (!next) return;
      if (model && beforeFitRef.current?.ptyId !== ptyId) {
        beforeFitRef.current = {
          ptyId,
          size: { cols: model.cols, rows: model.rows },
        };
      }
      lastSentRef.current = next;
      void sendResize(ptyId, next).catch(() => {
        // Redone on the next viewport change or wake, never in a loop.
        lastSentRef.current = null;
      });
    }, 150);
    return () => clearTimeout(timer);
  }, [fits, metrics, box.width, box.height, ptyId, active]);

  // Fit turned off: give the shell back the size it had, or it stays the
  // phone's size until another view takes it (never, on a headless host).
  // shortcut: the size is kept in memory only, so a reload with Fit on
  // forgets it; store it per shell if that turns out to matter.
  useEffect(() => {
    if (fits) return;
    const before = beforeFitRef.current;
    beforeFitRef.current = null;
    if (before?.ptyId !== ptyId) return;
    void sendResize(ptyId, before.size).catch(() => undefined);
  }, [fits, ptyId]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;
    let source: EventSource | null = null;
    let onVisibility: (() => void) | null = null;
    let renderer: WebGlCellRenderer | null = null;
    let model: AdaptedGhosttyTerminalModel | null = null;
    let metrics: TerminalFontMetrics | null = null;
    let theme = fallbackTheme();
    let frame = 0;
    lastSentRef.current = null;

    const paint = () => {
      frame = 0;
      if (!renderer || !model) return;
      // Inside a synchronized update the screen may be half drawn (a TUI's
      // cleared frame); the model's damage callback repaints when it ends.
      if (model.deferPresentation()) return;
      renderer.resize(model.cols, model.rows);
      renderer.render({
        model,
        damage: model.consumeDamage(),
        cursorVisible: true,
        textBlinkVisible: true,
        selection: null,
        searchMatchAt: () => 0,
      });
      // The grid's own size, not the canvas's: the renderer keeps a canvas
      // a little larger than the grid so nearby sizes reuse it.
      if (!metrics) return;
      const { width, height } = gridCssSize(model.cols, model.rows, metrics);
      setNatural((previous) =>
        previous.width === width && previous.height === height
          ? previous
          : { width, height },
      );
      cellWidthRef.current = model.cols ? width / model.cols : 0;
      cellHeightRef.current = model.rows ? height / model.rows : 0;
      const back = model.scrollPosition().offset > 0;
      setScrolledBack((previous) => (previous === back ? previous : back));
      const viewport = viewportRef.current;
      if (viewport && cellWidthRef.current) {
        const target = followCursorScrollLeft(
          cursorSpan(model, cellWidthRef.current, scaleRef.current),
          viewport,
          followingRef.current,
        );
        if (target !== null) viewport.scrollLeft = target;
      }
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(paint);
    };

    const profile = (): WebGlRendererProfile | null =>
      metrics
        ? { metrics, theme, scale: metrics.scale, contrast: NO_TEXT_CONTRAST }
        : null;
    const failed = (error: Error) => {
      setStatus("error");
      setMessage(error.message);
    };

    void (async () => {
      try {
        const core = await loadGhosttyCore();
        if (disposed) return;
        let controller: GhosttyBlocks | null = null;
        model = createRemoteModel(core, 80, 24, (event) =>
          controller?.handle(event, ""),
        );
        if (blocks) controller = new GhosttyBlocks(model);
        metrics = await measureTerminalFont(WEB_TERMINAL_FONT);
        if (disposed) return;
        setMetrics(metrics);
        if (controller) {
          setBlockSurface({
            controller,
            model,
            cellHeight: metrics.cellHeight,
          });
        }
        const initial = profile();
        if (!initial) return;
        renderer = new WebGlCellRenderer();
        renderer.configure(initial, schedule, failed);
        renderer.attach(host);
        model.subscribeDamage(schedule);

        modelRef.current = model;
        const feed = new RemoteTerminalFeed(model);
        // A hidden browser tab gives its connection back: over plain HTTP a
        // browser allows six to one address, shared by all its tabs, and a
        // terminal starved of one stops taking input. A new stream starts
        // with a snapshot, so the view is whole again when the tab returns.
        let exited = false;
        const connect = () => {
          const events = new EventSource(`/api/pty/${ptyId}/stream`);
          source = events;

          const applyTheme = () => {
            const next = feed.theme
              ? gpuThemeFromRemote(feed.theme, theme)
              : theme;
            const changed =
              next.background.join() !== theme.background.join() ||
              next.foreground.join() !== theme.foreground.join() ||
              next.cursor.join() !== theme.cursor.join();
            theme = next;
            const nextProfile = profile();
            if (changed && nextProfile) {
              renderer?.configure(nextProfile, schedule, failed);
              schedule();
            }
          };

          events.addEventListener("open", () => setStatus("live"));
          events.addEventListener("meta", (event) => {
            const meta = JSON.parse((event as MessageEvent<string>).data);
            feed.meta(meta);
            applyTheme();
            setStatus("live");
            schedule();
          });
          events.addEventListener("snapshot", (event) => {
            const message = event as MessageEvent<string>;
            feed.snapshot(message.lastEventId, message.data);
            schedule();
          });
          events.addEventListener("data", (event) => {
            const message = event as MessageEvent<string>;
            feed.data(message.lastEventId, message.data);
            schedule();
          });
          events.addEventListener("resize", (event) => {
            feed.resize(JSON.parse((event as MessageEvent<string>).data));
            schedule();
          });
          events.addEventListener("exit", (event) => {
            exited = true;
            feed.exit(JSON.parse((event as MessageEvent<string>).data));
            setStatus("closed");
            events.close();
            schedule();
          });
          events.addEventListener("error", () => {
            setStatus((previous) =>
              previous === "closed" ? previous : "reconnecting",
            );
          });
        };
        onVisibility = () => {
          if (document.visibilityState === "hidden") {
            source?.close();
            source = null;
          } else if (!source && !exited && !disposed) connect();
        };
        document.addEventListener("visibilitychange", onVisibility);
        if (document.visibilityState !== "hidden") connect();
        return;
      } catch (error) {
        if (disposed) return;
        setStatus("error");
        setMessage(error instanceof Error ? error.message : String(error));
      }
    })();

    return () => {
      disposed = true;
      modelRef.current = null;
      source?.close();
      if (onVisibility)
        document.removeEventListener("visibilitychange", onVisibility);
      if (frame) cancelAnimationFrame(frame);
      model?.dispose();
      renderer?.dispose();
    };
  }, [ptyId, blocks]);

  const sendBytes = (bytes: Uint8Array) => {
    void sendInput(ptyId, bytes).catch(() => undefined);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const model = modelRef.current;
    if (!model || event.nativeEvent.isComposing) return;
    const bytes = encodeKeydown(model, event.nativeEvent, {
      ctrl: mods.ctrl,
      alt: mods.alt,
    });
    if (!bytes) return;
    event.preventDefault();
    setMods(NO_MODS);
    sendBytes(bytes);
  };

  /** A key row press or typed character: modifiers apply once, then release. */
  const sendKey = (code: RowKeyCode) => {
    const model = modelRef.current;
    if (model) sendBytes(encodeRowKey(model, code, mods));
    setMods(NO_MODS);
  };
  const sendChar = (char: string) => {
    sendBytes(applyStickyMods(new TextEncoder().encode(char), mods));
    setMods(NO_MODS);
  };

  const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const model = modelRef.current;
    const text = event.clipboardData.getData("text");
    if (!model || !text) return;
    event.preventDefault();
    sendBytes(encodePaste(model, text));
  };

  const fit = fits
    ? fittedScale(box, natural)
    : readingScale(box.width, natural.width, zoom);
  scaleRef.current = fit;

  /** Moves the terminal's scrollback by `dy` pixels (positive: newer). */
  const scrollback = (dy: number) => {
    const model = modelRef.current;
    if (!model) return;
    const step = scrollbackStep(
      scrollPendingRef.current + dy,
      cellHeightRef.current * scaleRef.current,
    );
    scrollPendingRef.current = step.rest;
    if (step.lines !== 0 && model.scrollBy(step.lines)) {
      setScrolledBack(model.scrollPosition().offset > 0);
    }
  };

  const pinchDistance = (touches: React.TouchList) =>
    Math.hypot(
      touches[0].clientX - touches[1].clientX,
      touches[0].clientY - touches[1].clientY,
    );

  // A zoom or a taller grid can push the newest lines out of view without a
  // scroll event.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when the drawn size changes
  useEffect(() => {
    const viewport = viewportRef.current;
    if (viewport) setAwayFromBottom(isAwayFromBottom(viewport));
  }, [fit, natural.height]);

  return (
    <div
      className="relative flex h-full min-h-0 w-full flex-col"
      // Fitted, no zoom bar sits under the terminal to clear the home bar.
      style={
        fits ? { paddingBottom: "env(safe-area-inset-bottom)" } : undefined
      }
    >
      <div className="relative min-h-0 flex-1">
        <div
          ref={viewportRef}
          // Fitted, the grid matches the box; a scrollbar would change the
          // box and the fit with it.
          className={`h-full bg-black ${fits ? "overflow-hidden" : "overflow-auto"}`}
          // Sideways panning stays native; a vertical swipe moves the zoomed
          // drawing first, then the terminal's scrollback. Two fingers zoom.
          style={{ touchAction: "pan-x" }}
          // Touching this view takes the shell back if another view
          // resized it meanwhile.
          onPointerDown={fits ? () => setActive((n) => n + 1) : undefined}
          onWheel={(event) => {
            const viewport = event.currentTarget;
            const dy =
              event.deltaMode === 1
                ? event.deltaY * cellHeightRef.current * scaleRef.current
                : event.deltaY;
            if (!viewportCanScroll(dy, viewport)) scrollback(dy);
          }}
          onScroll={(event) => {
            const viewport = event.currentTarget;
            setAwayFromBottom(isAwayFromBottom(viewport));
            const model = modelRef.current;
            if (model && cellWidthRef.current) {
              followingRef.current = cursorInView(
                cursorSpan(model, cellWidthRef.current, scaleRef.current),
                viewport,
              );
            }
          }}
          onTouchStart={(event) => {
            swipeRef.current =
              event.touches.length === 1
                ? { y: event.touches[0].clientY }
                : null;
            if (event.touches.length === 2 && !fits) {
              pinchRef.current = {
                distance: pinchDistance(event.touches),
                zoom,
              };
            }
          }}
          onTouchMove={(event) => {
            const swipe = swipeRef.current;
            if (swipe && event.touches.length === 1) {
              const y = event.touches[0].clientY;
              const dy = swipe.y - y;
              swipe.y = y;
              const viewport = event.currentTarget;
              if (viewportCanScroll(dy, viewport)) viewport.scrollTop += dy;
              else scrollback(dy);
              return;
            }
            const pinch = pinchRef.current;
            if (!pinch || event.touches.length !== 2 || !pinch.distance) return;
            setZoom(
              clampZoom(
                (pinch.zoom * pinchDistance(event.touches)) / pinch.distance,
              ),
            );
          }}
          onTouchEnd={(event) => {
            if (event.touches.length < 2) pinchRef.current = null;
            if (event.touches.length === 0) swipeRef.current = null;
          }}
        >
          <div
            style={{
              width: natural.width ? natural.width * fit : undefined,
              height: natural.height ? natural.height * fit : undefined,
            }}
          >
            <div
              className="relative"
              style={{
                width: natural.width || undefined,
                height: natural.height || undefined,
                transform: `scale(${fit})`,
                transformOrigin: "top left",
              }}
            >
              <div ref={hostRef} className="absolute inset-0 overflow-hidden" />
              {blockSurface ? (
                <RemoteBlockOverlay
                  controller={blockSurface.controller}
                  model={blockSurface.model}
                  cellHeight={blockSurface.cellHeight}
                />
              ) : null}
              <textarea
                ref={inputRef}
                readOnly={!typing}
                aria-label="Terminal input"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                className="absolute inset-0 size-full resize-none bg-transparent p-0 text-transparent caret-transparent outline-none"
              />
            </div>
          </div>
        </div>
        {awayFromBottom || scrolledBack ? (
          <button
            type="button"
            aria-label="Jump to bottom"
            title="Jump to bottom"
            data-remote-touch-target=""
            className="absolute bottom-3 right-4 z-10 flex size-9 items-center justify-center rounded-full border border-border bg-card/90 text-foreground shadow-sm hover:bg-accent"
            onClick={() => {
              const viewport = viewportRef.current;
              if (viewport) viewport.scrollTop = viewport.scrollHeight;
              scrollPendingRef.current = 0;
              if (modelRef.current?.scrollToBottom()) setScrolledBack(false);
            }}
          >
            ↓
          </button>
        ) : null}
      </div>

      {status !== "live" ? (
        <div className="pointer-events-none absolute inset-x-0 top-0 flex justify-center p-2">
          <span className="rounded-full bg-black/70 px-2 py-1 text-xs text-white">
            {status === "loading"
              ? "Opening terminal…"
              : status === "reconnecting"
                ? "Reconnecting…"
                : status === "closed"
                  ? "This terminal has exited."
                  : (message ?? "The terminal could not be shown.")}
          </span>
        </div>
      ) : null}

      {typing ? (
        <TypingBar
          onKey={sendKey}
          onChar={sendChar}
          onText={(text) => {
            const model = modelRef.current;
            if (model) sendBytes(encodePaste(model, text));
          }}
          onInterrupt={() => {
            sendBytes(Uint8Array.of(3));
            setMods(NO_MODS);
          }}
          mods={mods}
          onMods={setMods}
        />
      ) : null}

      {fits ? null : (
        <div
          className="flex items-center justify-end gap-1 border-t border-border bg-card px-2 py-1 text-xs"
          style={{ paddingBottom: "max(0.25rem, env(safe-area-inset-bottom))" }}
        >
          <button
            type="button"
            onClick={() => setZoom((value) => clampZoom(value - 0.1))}
            className="rounded px-2 py-1 hover:bg-accent"
            aria-label="Zoom out"
            data-remote-touch-target=""
          >
            −
          </button>
          <button
            type="button"
            onClick={() => setZoom(1)}
            className="rounded px-2 py-1 tabular-nums hover:bg-accent"
            data-remote-touch-target=""
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            onClick={() => setZoom((value) => clampZoom(value + 0.1))}
            className="rounded px-2 py-1 hover:bg-accent"
            aria-label="Zoom in"
            data-remote-touch-target=""
          >
            +
          </button>
        </div>
      )}
    </div>
  );
}

/** The cursor cell in the viewport's scrolled CSS pixels. */
function cursorSpan(
  model: AdaptedGhosttyTerminalModel,
  cellWidth: number,
  scale: number,
): CursorSpan {
  const left = model.cursor().x * cellWidth * scale;
  return { left, right: left + cellWidth * scale };
}

/** The view is scrolled up from its newest lines by more than a few pixels. */
export function isAwayFromBottom(el: {
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
}): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight > 8;
}
