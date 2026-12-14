import "./FileMedia.css";
import type { WorkspaceEnv } from "@/core/commands";
import { createAssetGrant } from "@/core/assetGrant";
import {
  bindMediaPlayback,
  type MediaPreviewKind,
} from "@/features/editor/lib/mediaPreview";
import {
  getWindowInactive,
  subscribeWindowInactive,
} from "@/features/theme";
import {
  createEffect,
  createSignal,
  Match,
  onSettled,
  Show,
  Switch,
} from "solid-js";

function Playback(props: {
  kind: "audio" | "video";
  src: string;
  active: boolean;
}) {
  const [inactive, setInactive] = createSignal(getWindowInactive());
  const [media, setMedia] = createSignal<HTMLMediaElement>();
  onSettled(() => {
    const sync = () => setInactive(getWindowInactive());
    const stop = subscribeWindowInactive(sync);
    sync();
    return stop;
  });
  const active = () => props.active && !inactive();
  createEffect(
    () => ({ element: media(), active: active() }),
    ({ element, active }) => element && bindMediaPlayback(element, active),
  );
  return (
    <Show
      when={props.kind === "video"}
      fallback={
        // biome-ignore lint/a11y/useMediaCaption: Local file previews cannot assume a caption track.
        <audio
          ref={setMedia}
          controls
          preload="metadata"
          class="w-full max-w-md"
          hidden={!active()}
          src={props.src}
        />
      }
    >
      {/* biome-ignore lint/a11y/useMediaCaption: Local file previews cannot assume captions. */}
      <video
        ref={setMedia}
        controls
        preload="metadata"
        class="max-w-full max-h-full"
        hidden={!active()}
        src={props.src}
      />
    </Show>
  );
}

export function FileMedia(props: {
  kind: MediaPreviewKind;
  path: string;
  workspace: WorkspaceEnv | null;
  active: boolean;
}) {
  const grant = createAssetGrant(
    () => props.path,
    () => props.workspace,
  );
  const name = () => props.path.split(/[\\/]/).pop();
  const [scale, setScale] = createSignal(1);
  const [offset, setOffset] = createSignal({ x: 0, y: 0 });
  let dragStart: { x: number; y: number; ox: number; oy: number } | null = null;
  const clampScale = (v: number) => Math.min(8, Math.max(0.25, v));
  async function copyImage(src: string) {
    try {
      const blob = await (await fetch(src)).blob();
      if (typeof ClipboardItem === "function")
        await navigator.clipboard.write([new ClipboardItem({ [blob.type || "image/png"]: blob })]);
    } catch {
      /* clipboard unavailable */
    }
  }
  return (
    <Show
      when={grant.urlFor(props.path)}
      fallback={
        <div class="p-4 text-xs text-muted-foreground">
          <Show when={grant.error()} fallback="Loading media preview…">
            {(error) => (
              <>
                <p role="alert">Media preview unavailable: {error()}</p>
                <button
                  type="button"
                  class="mt-2 underline"
                  onClick={grant.retry}
                >
                  Retry
                </button>
              </>
            )}
          </Show>
        </div>
      }
    >
      {(src) => (
        <div class="flex h-full min-h-0 flex-col items-center justify-center bg-background p-4 overflow-auto">
          <Switch>
            <Match when={props.kind === "image"}>
              <div class="flex flex-col items-center gap-2">
                <div
                  class="max-h-full overflow-hidden"
                  onWheel={(e) => {
                    if (e.ctrlKey || e.metaKey) {
                      e.preventDefault();
                      setScale((s) => clampScale(s + (e.deltaY < 0 ? 0.1 : -0.1)));
                    }
                  }}
                  onPointerDown={(e) => {
                    dragStart = { x: e.clientX, y: e.clientY, ox: offset().x, oy: offset().y };
                  }}
                  onPointerMove={(e) => {
                    if (!dragStart) return;
                    setOffset({ x: dragStart.ox + e.clientX - dragStart.x, y: dragStart.oy + e.clientY - dragStart.y });
                  }}
                  onPointerUp={() => (dragStart = null)}
                  onPointerLeave={() => (dragStart = null)}
                >
                  <img
                    src={src()}
                    loading="lazy"
                    decoding="async"
                    draggable={false}
                    class="max-w-full max-h-full object-contain rounded-md border border-border shadow-sm select-none"
                    style={{
                      "background-image":
                        "conic-gradient(var(--muted) 0.25turn, transparent 0.25turn 0.5turn, var(--muted) 0.5turn 0.75turn, transparent 0.75turn)",
                      transform: `translate(${offset().x}px, ${offset().y}px) scale(${scale()})`,
                    }}
                    alt={name()}
                  />
                </div>
                <div class="flex items-center gap-1 text-[11px]">
                  <button type="button" class="rounded px-2 py-0.5 hover:bg-accent" onClick={() => setScale((s) => clampScale(s - 0.25))}>−</button>
                  <span class="tabular-nums">{Math.round(scale() * 100)}%</span>
                  <button type="button" class="rounded px-2 py-0.5 hover:bg-accent" onClick={() => setScale((s) => clampScale(s + 0.25))}>+</button>
                  <button type="button" class="rounded px-2 py-0.5 hover:bg-accent" onClick={() => { setScale(1); setOffset({ x: 0, y: 0 }); }}>Reset</button>
                  <button type="button" class="rounded px-2 py-0.5 hover:bg-accent" onClick={() => void copyImage(src())}>Copy image</button>
                </div>
              </div>
            </Match>
            <Match when={props.kind === "pdf"}>
              <iframe
                src={src()}
                class="w-full h-full border-none"
                title={name()}
              />
            </Match>
            <Match when={props.kind === "video" || props.kind === "audio"}>
              <Playback
                kind={props.kind === "video" ? "video" : "audio"}
                src={src()}
                active={props.active}
              />
            </Match>
          </Switch>
        </div>
      )}
    </Show>
  );
}
