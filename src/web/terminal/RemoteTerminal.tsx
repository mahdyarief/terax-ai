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
import { useEffect, useRef, useState } from "react";
import { RemoteError, sendInput, sendResize } from "../api";
import { RemoteTerminalFeed } from "./feed";
import { encodeCtrlLetter, encodeKeydown, encodePaste } from "./input";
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
  desktopRestore,
  desktopToRemember,
  followCursorScrollLeft,
  type GridSize,
  isMobileSize,
  parseRememberedSizes,
  parseStoredZoom,
  type RememberedSizes,
  readingScale,
  resizeToSend,
  sameSize,
  scrollbackStep,
  sizesKey,
  viewportCanScroll,
  ZOOM_KEY,
} from "./view";

type Status = "loading" | "live" | "reconnecting" | "closed" | "error";

/**
 * One terminal as the browser sees it: the PTY's replay log in, Ghostty's WASM
 * core and the WebGL renderer out. By default the view is scaled to fit, no
 * smaller than readable text (wider grids scroll sideways and follow the
 * cursor), and never resizes the shell. A device that may type gets a
 * Desktop | Mobile switch: Mobile resizes the shell to this screen, Desktop
 * puts it back. One shell has one size, so the last resizer (this page or the
 * desktop's next fit) wins.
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
  /** The device holds the input grant: offer the Desktop | Mobile switch,
   * whether or not typing is on. */
  canResize?: boolean;
}) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const modelRef = useRef<AdaptedGhosttyTerminalModel | null>(null);
  const [ctrl, setCtrl] = useState(false);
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
  const [mode, setMode] = useState<"desktop" | "mobile">("desktop");
  /** The shell's size as drawn: the replay's, whoever resized it. */
  const [grid, setGrid] = useState<GridSize | null>(null);
  /** The host knows the size its own view last gave this shell. */
  const [viewKnown, setViewKnown] = useState(false);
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
  /** The shell's size when Mobile was switched on in this page. */
  const desktopForMobileRef = useRef<GridSize | null>(null);
  const mobile = canResize && mode === "mobile";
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

  // Mobile: one resize per real size change, debounced through a rotation or
  // the keyboard sliding in. Only the viewport drives this; the replay's
  // resize events (ours echoed, or the desktop's) never do, or two views would
  // answer each other's resizes forever. A reload sends nothing: the fit
  // equals the shell's size, and Mobile waits for the device to type.
  useEffect(() => {
    if (!mobile || !metrics || !box.width || !box.height) return;
    const timer = setTimeout(() => {
      const model = modelRef.current;
      const next = resizeToSend(
        fitTerminalViewport(box.width, box.height, metrics),
        lastSentRef.current,
        model ? { cols: model.cols, rows: model.rows } : null,
      );
      if (!next) return;
      lastSentRef.current = next;
      const desktop =
        desktopForMobileRef.current ?? readSizes(ptyId)?.desktop ?? null;
      if (desktop) writeSizes(ptyId, { desktop, phone: next });
      void sendResize(ptyId, next).catch(() => {
        // Redone on the next viewport change, never retried in a loop.
        lastSentRef.current = null;
      });
    }, 150);
    return () => clearTimeout(timer);
  }, [mobile, metrics, box.width, box.height, ptyId]);

  const switchToMobile = () => {
    if (!grid) return;
    desktopForMobileRef.current = desktopToRemember(grid, readSizes(ptyId));
    lastSentRef.current = null;
    setMode("mobile");
  };

  const restore = desktopRestore(grid, readSizes(ptyId), viewKnown);
  const switchToDesktop = () => {
    if (restore === "unknown") return;
    setMode("desktop");
    lastSentRef.current = null;
    desktopForMobileRef.current = null;
    if (restore === null) return;
    void sendResize(ptyId, restore)
      .then(() => writeSizes(ptyId, null))
      .catch((error: unknown) => {
        if (error instanceof RemoteError && error.status === 409) {
          setViewKnown(false);
        }
      });
  };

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
    // A new terminal starts in Desktop until its first meta says otherwise.
    let detected = false;
    setMode("desktop");
    setViewKnown(false);
    lastSentRef.current = null;
    desktopForMobileRef.current = null;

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
      const width =
        Number.parseFloat(renderer.canvas.style.width) || renderer.canvas.width;
      const height =
        Number.parseFloat(renderer.canvas.style.height) ||
        renderer.canvas.height;
      setNatural((previous) =>
        previous.width === width && previous.height === height
          ? previous
          : { width, height },
      );
      const size = { cols: model.cols, rows: model.rows };
      setGrid((previous) => (sameSize(previous, size) ? previous : size));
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
            setViewKnown(Array.isArray(meta.viewSize));
            // The shell still has the phone size this device gave it.
            if (!detected) {
              detected = true;
              const size = { cols: feed.cols, rows: feed.rows };
              if (isMobileSize(size, readSizes(ptyId))) setMode("mobile");
            }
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
    const bytes = encodeKeydown(model, event.nativeEvent, { ctrl });
    if (!bytes) return;
    event.preventDefault();
    setCtrl(false);
    sendBytes(bytes);
  };

  const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const model = modelRef.current;
    const text = event.clipboardData.getData("text");
    if (!model || !text) return;
    event.preventDefault();
    sendBytes(encodePaste(model, text));
  };

  const fit = mobile ? 1 : readingScale(box.width, natural.width, zoom);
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
    <div className="relative flex h-full min-h-0 w-full flex-col">
      <div className="relative min-h-0 flex-1">
        <div
          ref={viewportRef}
          // Fitted, the grid matches the box; a scrollbar would change the
          // box and the fit with it.
          className={`h-full bg-black ${mobile ? "overflow-hidden" : "overflow-auto"}`}
          // Sideways panning stays native; a vertical swipe moves the zoomed
          // drawing first, then the terminal's scrollback. Two fingers zoom.
          style={{ touchAction: "pan-x" }}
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
            if (event.touches.length === 2 && !mobile) {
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
              <div ref={hostRef} className="absolute inset-0" />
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
          onBytes={sendBytes}
          onText={(text) => {
            const model = modelRef.current;
            if (model) sendBytes(encodePaste(model, text));
          }}
          onCtrlLetter={(letter) => sendBytes(encodeCtrlLetter(letter))}
          ctrl={ctrl}
          onCtrl={setCtrl}
        />
      ) : null}

      <div
        className="flex items-center justify-end gap-1 border-t border-border bg-card px-2 py-1 text-xs"
        style={{ paddingBottom: "max(0.25rem, env(safe-area-inset-bottom))" }}
      >
        {canResize ? (
          <fieldset className="mr-auto flex rounded border border-border">
            <legend className="sr-only">Terminal size</legend>
            <button
              type="button"
              aria-pressed={!mobile}
              disabled={restore === "unknown"}
              title={
                restore === "unknown"
                  ? "desktop size unknown — resize the desktop pane"
                  : "Put the terminal back to the desktop's size and read it scaled."
              }
              // Also while Desktop shows: the shell may still have the size
              // another device's Mobile gave it.
              onClick={switchToDesktop}
              className={`rounded-l px-2 py-1 disabled:opacity-50 ${mobile ? "hover:bg-accent" : "bg-accent"}`}
              data-remote-touch-target=""
            >
              Desktop
            </button>
            <button
              type="button"
              aria-pressed={mobile}
              title="Resize the terminal to this screen. The desktop shows it at this size until it resizes it back."
              onClick={() => {
                if (!mobile) switchToMobile();
              }}
              className={`rounded-r px-2 py-1 ${mobile ? "bg-accent" : "hover:bg-accent"}`}
              data-remote-touch-target=""
            >
              Mobile
            </button>
          </fieldset>
        ) : null}
        {mobile ? null : (
          <>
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
          </>
        )}
      </div>
    </div>
  );
}

function readSizes(ptyId: number): RememberedSizes | null {
  try {
    return parseRememberedSizes(localStorage.getItem(sizesKey(ptyId)));
  } catch {
    return null;
  }
}

/** Null forgets them: the shell is back at its desktop size. */
function writeSizes(ptyId: number, sizes: RememberedSizes | null): void {
  try {
    if (sizes) localStorage.setItem(sizesKey(ptyId), JSON.stringify(sizes));
    else localStorage.removeItem(sizesKey(ptyId));
  } catch {
    // Private mode or storage full: Desktop falls back to the host's size.
  }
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
