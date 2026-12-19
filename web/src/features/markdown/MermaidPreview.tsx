import { useZoomPan } from "@/features/editor/lib/useZoomPan";
import { svgNaturalSize } from "@/features/editor/lib/zoomPan";
import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  Show,
} from "solid-js";
import {
  copyMermaidPng,
  copySvgToClipboard,
  downloadMermaidPng,
} from "./lib/mermaidCopy";
import {
  applyMermaidResult,
  initialMermaidPreview,
  type MermaidPreviewState,
} from "./lib/mermaidPreview";

function isDark(): boolean {
  return document.documentElement.classList.contains("dark");
}

function useDarkMode() {
  const [dark, setDark] = createSignal(isDark());
  createEffect(
    () => true,
    () => {
      const observer = new MutationObserver(() => setDark(isDark()));
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["class"],
      });
      onCleanup(() => observer.disconnect());
    },
  );
  return dark;
}

export function MermaidPreview(props: { code: string }) {
  const dark = useDarkMode();
  const [state, setState] = createSignal<MermaidPreviewState>(
    initialMermaidPreview,
  );
  let seq = 0;
  const baseId = `terax-mermaid-file-${Math.random().toString(36).slice(2, 10)}`;

  createEffect(
    () => [props.code, dark()] as const,
    ([code]) => {
      if (!code.trim()) {
        setState((s) => applyMermaidResult(s, { kind: "empty" }));
        return;
      }
      let alive = true;
      const id = `${baseId}-${++seq}`;
      void (async () => {
        try {
          const mod = await import("mermaid");
          const mermaid = (mod as { default?: any }).default ?? mod;
          mermaid.initialize({
            startOnLoad: false,
            securityLevel: "strict",
            suppressErrorRendering: true,
            theme: dark() ? "dark" : "default",
          });
          const { svg } = await mermaid.render(id, code);
          if (alive)
            setState((s) => applyMermaidResult(s, { kind: "ok", svg }));
        } catch (error) {
          document.getElementById(id)?.remove();
          document.getElementById(`d${id}`)?.remove();
          if (alive) {
            setState((s) =>
              applyMermaidResult(s, {
                kind: "error",
                message: error instanceof Error ? error.message : String(error),
              }),
            );
          }
        }
      })();
      onCleanup(() => {
        alive = false;
      });
    },
  );

  const svg = () => state().svg;
  const natural = createMemo(() => {
    const s = svg();
    return s ? svgNaturalSize(s) : null;
  });
  const zoom = useZoomPan(
    natural,
    () => (natural() ? `${natural()!.width}x${natural()!.height}` : "svg"),
    { width: 48, height: 72 },
  );
  const [busy, setBusy] = createSignal(false);

  const run = (fn: (code: string) => Promise<void>) => {
    if (busy()) return;
    setBusy(true);
    void fn(props.code)
      .catch(() => {})
      .finally(() => setBusy(false));
  };

  return (
    <Show
      when={svg()}
      fallback={
        <div class="relative h-full min-h-0 bg-background">
          <Show
            when={state().error}
            fallback={
              <p class="p-6 pt-12 text-center text-xs text-muted-foreground">
                {state().loading ? "Rendering diagram…" : "Empty diagram"}
              </p>
            }
          >
            {(err) => (
              <div
                role="alert"
                class="border-b border-destructive/30 bg-[color-mix(in_srgb,var(--destructive)_10%,var(--background))] px-4 py-1.5 text-[11.5px] text-destructive"
              >
                Diagram could not be rendered: {err()}
              </div>
            )}
          </Show>
        </div>
      }
    >
      {(s) => (
        <div class="relative h-full min-h-0">
          <div
            ref={zoom.setViewport}
            class="terax-visible-scrollbar h-full min-h-0 overflow-auto bg-background"
            style={{ "touch-action": "pan-x pan-y" }}
            onDblClick={(event) =>
              zoom.toggle({ x: event.clientX, y: event.clientY })
            }
          >
            <Show when={state().error}>
              {(err) => (
                <div
                  role="alert"
                  class="sticky top-0 left-0 z-10 border-b border-destructive/30 bg-[color-mix(in_srgb,var(--destructive)_10%,var(--background))] px-4 py-1.5 pe-40 text-[11.5px] text-destructive"
                >
                  Diagram could not be rendered: {err()}
                  <span class="text-muted-foreground">
                    {" "}
                    · showing the last version that rendered
                  </span>
                </div>
              )}
            </Show>
            <div class="flex min-h-full w-max min-w-full items-center justify-center p-6 pt-12">
              <div
                ref={zoom.setContent}
                class={
                  natural()
                    ? "shrink-0 [&_svg]:size-full! [&_svg]:max-w-none!"
                    : "[&_svg]:h-auto [&_svg]:max-w-full"
                }
                style={
                  zoom.size()
                    ? {
                        width: `${zoom.size()!.width}px`,
                        height: `${zoom.size()!.height}px`,
                      }
                    : undefined
                }
                innerHTML={s()}
              />
            </div>
          </div>
          <Show when={natural()}>
            <div class="absolute right-3 bottom-3 z-10 flex items-center gap-1">
              <button
                type="button"
                class="rounded-md border border-border bg-popover/95 px-1.5 py-1 text-[11px] text-muted-foreground shadow-sm hover:text-foreground disabled:opacity-50"
                disabled={busy()}
                onClick={() => run(copyMermaidPng)}
              >
                Copy PNG
              </button>
              <button
                type="button"
                class="rounded-md border border-border bg-popover/95 px-1.5 py-1 text-[11px] text-muted-foreground shadow-sm hover:text-foreground disabled:opacity-50"
                disabled={busy()}
                onClick={() => run(() => copySvgToClipboard(svg()!))}
              >
                Copy SVG
              </button>
              <button
                type="button"
                class="rounded-md border border-border bg-popover/95 px-1.5 py-1 text-[11px] text-muted-foreground shadow-sm hover:text-foreground disabled:opacity-50"
                disabled={busy()}
                onClick={() => run(downloadMermaidPng)}
              >
                Download PNG
              </button>
              <div class="rounded-md border border-border bg-popover text-xs shadow-sm flex items-center gap-0.5 px-1 py-0.5">
                <button
                  type="button"
                  class="px-1 hover:bg-accent rounded"
                  onClick={() => zoom.zoomOut()}
                >
                  -
                </button>
                <button
                  type="button"
                  class="px-1 hover:bg-accent rounded min-w-10 text-center"
                  onClick={() => zoom.fit()}
                >
                  {Math.round(zoom.scale() * 100)}%
                </button>
                <button
                  type="button"
                  class="px-1 hover:bg-accent rounded"
                  onClick={() => zoom.zoomIn()}
                >
                  +
                </button>
              </div>
            </div>
          </Show>
        </div>
      )}
    </Show>
  );
}
