import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import { ArrowExpandDiagonal01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useId, useState } from "react";
import { loadMermaid } from "./loadMermaid";
import { MermaidCanvas } from "./MermaidCanvas";
import { MermaidCopyButtons, useMermaidCopy } from "./lib/mermaidCopy";

export { loadMermaid };

type State =
  | { kind: "loading" }
  | { kind: "ready"; svg: string }
  | { kind: "error"; message: string };

/**
 * Renders a ```mermaid fence as a diagram, or as its source if it is invalid.
 * The diagram stays fitted inline (a document, not a viewer); its toolbar
 * and a click open the large viewer with zoom and copy actions.
 */
export function MermaidBlock({ code }: { code: string }) {
  const id = `terax-mermaid-${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const [state, setState] = useState<State>({ kind: "loading" });
  const [open, setOpen] = useState(false);
  const copy = useMermaidCopy(
    code,
    state.kind === "ready" ? state.svg : undefined,
  );

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const mermaid = await loadMermaid();
        mermaid.initialize({
          startOnLoad: false,
          // "strict" sanitizes labels and disables click handlers.
          securityLevel: "strict",
          suppressErrorRendering: true,
          theme: document.documentElement.classList.contains("dark")
            ? "dark"
            : "default",
        });
        const { svg } = await mermaid.render(id, code);
        if (alive) setState({ kind: "ready", svg });
      } catch (error) {
        // A failed render can leave its scratch element behind.
        document.getElementById(id)?.remove();
        document.getElementById(`d${id}`)?.remove();
        if (alive) {
          setState({
            kind: "error",
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [code, id]);

  if (state.kind === "ready") {
    const toolbarButton =
      "flex items-center gap-1 rounded-md border border-border bg-popover/95 px-1.5 py-1 text-[11px] shadow-sm text-muted-foreground hover:text-foreground disabled:opacity-50";
    return (
      <>
        <div className="group relative my-4">
          <div
            className="flex justify-center overflow-x-auto [&_svg]:h-auto [&_svg]:max-w-full"
            // Clicking the diagram expands it; the toolbar stays keyboard-only reachable too.
            onClick={() => setOpen(true)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                setOpen(true);
              }
            }}
            role="button"
            tabIndex={0}
            aria-label="Diagram: open large view"
            title="Open large view"
            // biome-ignore lint/security/noDangerouslySetInnerHtml: SVG produced by mermaid in strict mode, which sanitizes it.
            dangerouslySetInnerHTML={{ __html: state.svg }}
          />
          <div className="absolute top-1 right-1 z-10 flex items-center gap-1 opacity-70 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
            <button
              type="button"
              onClick={() => setOpen(true)}
              title="Expand"
              aria-label="Expand diagram"
              className={toolbarButton}
            >
              <HugeiconsIcon icon={ArrowExpandDiagonal01Icon} size={12} />
              Expand
            </button>
            <MermaidCopyButtons
              copyPng={copy.copyPng}
              copySvg={copy.copySvg}
              busy={copy.busy}
            />
          </div>
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent
            showCloseButton={false}
            className="flex h-[min(90vh,900px)] w-[min(94vw,1200px)] max-w-none flex-col gap-2 rounded-lg p-3 sm:max-w-none"
            aria-describedby={undefined}
          >
            <div className="flex items-center justify-between gap-2">
              <DialogTitle className="text-xs">Diagram</DialogTitle>
              <div className="flex items-center gap-1">
                <MermaidCopyButtons
                  copyPng={copy.copyPng}
                  copySvg={copy.copySvg}
                  busy={copy.busy}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    copy.downloadPng();
                  }}
                  disabled={copy.busy}
                  title="Download PNG"
                  aria-label="Download diagram as PNG"
                >
                  Download PNG
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setOpen(false)}
                  aria-label="Close diagram view"
                >
                  Close
                </Button>
              </div>
            </div>
            <div className="min-h-0 flex-1">
              <MermaidCanvas svg={state.svg} resetKey={`inline-${id}`} />
            </div>
          </DialogContent>
        </Dialog>
      </>
    );
  }
  return (
    <div className="my-4 rounded-md border border-border/60 bg-muted/30 p-3 text-[12px]">
      {state.kind === "error" ? (
        <p role="alert" className="mb-2 text-destructive">
          Diagram could not be rendered: {state.message.split("\n")[0]}
        </p>
      ) : (
        <p className="mb-2 text-muted-foreground">Rendering diagram…</p>
      )}
      <pre className="overflow-x-auto font-mono text-[11.5px] text-muted-foreground">
        {code}
      </pre>
    </div>
  );
}
