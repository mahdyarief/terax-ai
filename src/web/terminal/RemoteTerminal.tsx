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
import { useEffect, useRef, useState } from "react";
import { sendInput } from "../api";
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

type Status = "loading" | "live" | "reconnecting" | "closed" | "error";

/**
 * One terminal as the browser sees it: the PTY's replay log in, Ghostty's WASM
 * core and the WebGL renderer out. The view is scaled to fit and never resizes
 * the desktop's terminal.
 */
export function RemoteTerminal({
  ptyId,
  blocks = false,
  typing = false,
}: {
  ptyId: number;
  blocks?: boolean;
  /** The device may type here: show a keyboard target and the key row. */
  typing?: boolean;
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
  const [viewportWidth, setViewportWidth] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [awayFromBottom, setAwayFromBottom] = useState(false);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const observer = new ResizeObserver(() => {
      setViewportWidth(viewport.clientWidth);
    });
    observer.observe(viewport);
    setViewportWidth(viewport.clientWidth);
    return () => observer.disconnect();
  }, []);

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

    const paint = () => {
      frame = 0;
      if (!renderer || !model) return;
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
            feed.meta(JSON.parse((event as MessageEvent<string>).data));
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

  const fit =
    viewportWidth && natural.width
      ? Math.min(1, viewportWidth / natural.width) * zoom
      : zoom;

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
          className="h-full overflow-auto bg-black"
          onScroll={(event) =>
            setAwayFromBottom(isAwayFromBottom(event.currentTarget))
          }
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
        {awayFromBottom ? (
          <button
            type="button"
            aria-label="Jump to bottom"
            title="Jump to bottom"
            data-remote-touch-target=""
            className="absolute bottom-3 right-4 z-10 flex size-9 items-center justify-center rounded-full border border-border bg-card/90 text-foreground shadow-sm hover:bg-accent"
            onClick={() => {
              const viewport = viewportRef.current;
              if (viewport) viewport.scrollTop = viewport.scrollHeight;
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
        <button
          type="button"
          onClick={() => setZoom((value) => Math.max(0.25, value - 0.1))}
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
          onClick={() => setZoom((value) => Math.min(4, value + 0.1))}
          className="rounded px-2 py-1 hover:bg-accent"
          aria-label="Zoom in"
          data-remote-touch-target=""
        >
          +
        </button>
      </div>
    </div>
  );
}

/** The view is scrolled up from its newest lines by more than a few pixels. */
export function isAwayFromBottom(el: {
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
}): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight > 8;
}
