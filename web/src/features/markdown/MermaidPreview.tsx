import { MermaidCanvas } from "./MermaidCanvas";
import { MermaidCopyButtons } from "./MermaidCopyButtons";
import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import {
  applyMermaidResult,
  initialMermaidPreview,
  type MermaidPreviewState,
} from "./lib/mermaidPreview";

let mermaidSeq = 0;

export function MermaidPreview(props: { code: string }) {
  const [dark, setDark] = createSignal(
    document.documentElement.classList.contains("dark"),
  );
  const [state, setState] = createSignal<MermaidPreviewState>(
    initialMermaidPreview,
  );

  const observer = new MutationObserver(() => {
    setDark(document.documentElement.classList.contains("dark"));
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class"],
  });
  onCleanup(() => observer.disconnect());

  createEffect(
    () => [props.code, dark()] as const,
    ([code, isDark]) => {
      let cancelled = false;
      onCleanup(() => {
        cancelled = true;
      });
      void (async () => {
        if (!code.trim()) {
          await Promise.resolve();
          if (cancelled) return;
          setState((prev) => applyMermaidResult(prev, { kind: "empty" }));
          return;
        }
        await Promise.resolve();
        if (cancelled) return;
        setState((prev) => ({
          ...prev,
          loading: prev.svg === null,
        }));
        try {
          const mod = await import("mermaid");
          const mermaid = (mod as { default?: any }).default ?? mod;
          (mermaid as { initialize?: (o: unknown) => void }).initialize?.({
            startOnLoad: false,
            securityLevel: "strict",
            suppressErrorRendering: true,
            theme: isDark ? "dark" : "default",
            htmlLabels: false,
            flowchart: { htmlLabels: false },
          });
          const id = `terax-mermaid-preview-${++mermaidSeq}`;
          const render = (mermaid as { render?: unknown }).render;
          const result = await (render as (id: string, text: string) => Promise<{ svg: string }>)(
            id,
            code,
          );
          if (cancelled) return;
          setState((prev) => applyMermaidResult(prev, { kind: "ok", svg: result.svg }));
        } catch (error) {
          if (cancelled) return;
          setState((prev) =>
            applyMermaidResult(prev, {
              kind: "error",
              message: error instanceof Error ? error.message : String(error),
            }),
          );
        }
      })();
    },
  );

  const svg = () => state().svg;
  const error = () => state().error;
  const loading = () => state().loading;
  const empty = () => !loading() && !error() && !svg() && !props.code.trim();

  return (
    <div class="flex min-h-0 flex-1 flex-col">
      <Show when={loading() && !svg()}>
        <p class="mb-2 text-[12px] text-muted-foreground">Rendering diagram…</p>
      </Show>
      <Show when={error()}>
        <p role="alert" class="mb-2 shrink-0 text-[12px] text-destructive">
          Diagram could not be rendered: {error()}
          {svg() ? " · showing the last version that rendered" : null}
        </p>
      </Show>
      <Show when={empty()}>
        <p class="mb-2 text-[12px] text-muted-foreground">Empty diagram</p>
      </Show>
      <Show when={svg()}>
        <div class="min-h-0 flex-1">
          <MermaidCanvas svg={svg()!}>
            <MermaidCopyButtons code={props.code} svg={svg()!} />
          </MermaidCanvas>
        </div>
      </Show>
      <Show when={!svg() && !loading() && !error() && props.code.trim()}>
        <pre class="overflow-x-auto font-mono text-[11.5px] text-muted-foreground">
          {props.code}
        </pre>
      </Show>
    </div>
  );
}
