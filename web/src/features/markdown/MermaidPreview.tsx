import {
  initialMermaidPreview,
  applyMermaidResult,
  type MermaidPreviewState,
} from "./lib/mermaidPreview";
import { copyMermaidPng, copySvgToClipboard } from "./lib/mermaidCopy";
import { MermaidCanvas } from "./MermaidCanvas";
import { createEffect, createSignal, Show } from "solid-js";
import { toast } from "@/ui/toast";

type MermaidApi = {
  initialize: (config: Record<string, unknown>) => void;
  render: (id: string, code: string) => Promise<{ svg: string }>;
};

let mermaidPromise: Promise<MermaidApi> | undefined;
let mermaidId = 0;

function loadMermaid(): Promise<MermaidApi> {
  if (!mermaidPromise) {
    mermaidPromise = import("mermaid").then(
      (module) => (module as { default?: MermaidApi }).default ?? (module as unknown as MermaidApi),
    );
  }
  return mermaidPromise;
}

function isDark(): boolean {
  return document.documentElement.classList.contains("dark");
}

export function MermaidPreview(props: { code: string }) {
  const [state, setState] = createSignal<MermaidPreviewState>(initialMermaidPreview);
  const [busy, setBusy] = createSignal<"svg" | "png" | null>(null);

  createEffect(
    () => props.code,
    (code) => {
      const theme = isDark() ? "dark" : "light";
      const id = `terax-mermaid-preview-${++mermaidId}`;
      let cancelled = false;
      setState((prev) => ({ ...prev, error: null }));
      void (async () => {
        try {
          const mermaid = await loadMermaid();
          mermaid.initialize({ startOnLoad: false, securityLevel: "strict", suppressErrorRendering: true, theme });
          const { svg } = await mermaid.render(id, code);
          if (cancelled) return;
          setState((prev) => applyMermaidResult(prev, { kind: "ok", svg }));
        } catch (error) {
          document.getElementById(id)?.remove();
          document.getElementById(`d${id}`)?.remove();
          if (cancelled) return;
          setState((prev) => applyMermaidResult(prev, { kind: "error", message: error instanceof Error ? error.message : String(error) }));
        }
      })();
      return () => { cancelled = true; };
    },
  );

  const copySvg = async () => {
    const svg = state().svg;
    if (!svg || busy()) return;
    setBusy("svg");
    try {
      await copySvgToClipboard(svg);
      toast.success("Copied as SVG");
    } catch (e) {
      toast.error("Failed to copy", { description: String(e) });
    } finally {
      setBusy(null);
    }
  };

  const copyPng = async () => {
    const svg = state().svg;
    if (!svg || busy()) return;
    setBusy("png");
    try {
      await copyMermaidPng(props.code);
      toast.success("Copied as PNG");
    } catch (e) {
      toast.error("Failed to copy", { description: String(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div class="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <Show when={state().error}>
        {(error) => <pre class="m-0 whitespace-pre-wrap p-3 text-destructive">{error()}</pre>}
      </Show>
      <div class="relative min-h-0 flex-1">
        <Show when={state().svg}>
          {(svg) => <MermaidCanvas svg={svg()} resetKey={props.code} />}
        </Show>
        <div class="absolute right-2 top-2 z-10 flex items-center gap-1 rounded-md border border-border bg-popover/95 p-1 shadow-sm">
          <button type="button" disabled={!state().svg || !!busy()} onClick={() => { void copySvg(); }} class="rounded px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50" title="Copy as SVG">SVG</button>
          <button type="button" disabled={!state().svg || !!busy()} onClick={() => { void copyPng(); }} class="rounded px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50" title="Copy as PNG">PNG</button>
        </div>
      </div>
    </div>
  );
}
