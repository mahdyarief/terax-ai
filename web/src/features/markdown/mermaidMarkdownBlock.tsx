import { Icon } from "@/ui/Icon";
import { Button } from "@/ui/button";
import { Dialog } from "@/ui/dialog";
import { ArrowExpandDiagonal01Icon, Copy01Icon } from "@hugeicons/core-free-icons";
import { createRoot, createSignal, Show } from "solid-js";
import { MermaidCanvas } from "./MermaidCanvas";
import {
  copyMermaidPng,
  copySvgToClipboard,
  downloadMermaidPng,
  errorText,
} from "./lib/mermaidCopy";
import { toast } from "@/ui/toast";

function MermaidBlockActions(props: { code: string; svg: string }) {
  const [busy, setBusy] = createSignal(false);
  const copyPng = async () => {
    if (busy()) return;
    setBusy(true);
    try {
      await copyMermaidPng(props.code);
      toast.success("Copied as PNG");
    } catch (error) {
      try {
        await downloadMermaidPng(props.code);
        toast("Copied as PNG is not available here — downloaded diagram.png", {
          description: errorText(error),
        });
      } catch (downloadError) {
        toast.error("Failed to copy", { description: errorText(downloadError) });
      }
    } finally {
      setBusy(false);
    }
  };
  const copySvg = async () => {
    if (busy()) return;
    setBusy(true);
    try {
      await copySvgToClipboard(props.svg);
      toast.success("Copied as SVG");
    } catch (error) {
      toast.error("Failed to copy", { description: errorText(error) });
    } finally {
      setBusy(false);
    }
  };
  const btn =
    "flex items-center gap-1 rounded-md border border-border bg-popover/95 px-1.5 py-1 text-[11px] shadow-sm text-muted-foreground hover:text-foreground disabled:opacity-50";
  return (
    <>
      <button
        type="button"
        class={btn}
        disabled={busy()}
        onClick={() => void copyPng()}
        title="Copy PNG"
        aria-label="Copy diagram as PNG"
      >
        <Icon icon={Copy01Icon} size={12} strokeWidth={1.75} />
        PNG
      </button>
      <button
        type="button"
        class={btn}
        disabled={busy()}
        onClick={() => void copySvg()}
        title="Copy SVG"
        aria-label="Copy diagram as SVG"
      >
        <Icon icon={Copy01Icon} size={12} strokeWidth={1.75} />
        SVG
      </button>
    </>
  );
}

function MermaidBlockIsland(props: {
  code: string;
  svg: string;
  svgWrap: HTMLElement;
}) {
  const [open, setOpen] = createSignal(false);
  const openViewer = () => setOpen(true);
  props.svgWrap.addEventListener("click", openViewer);
  props.svgWrap.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openViewer();
    }
  });
  props.svgWrap.setAttribute("role", "button");
  props.svgWrap.tabIndex = 0;
  props.svgWrap.setAttribute("aria-label", "Diagram: open large view");
  props.svgWrap.title = "Open large view";

  return (
    <>
      <div class="absolute top-1 right-1 z-10 flex items-center gap-1 opacity-70 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
        <button
          type="button"
          onClick={openViewer}
          title="Expand"
          aria-label="Expand diagram"
          class="flex items-center gap-1 rounded-md border border-border bg-popover/95 px-1.5 py-1 text-[11px] shadow-sm text-muted-foreground hover:text-foreground"
        >
          <Icon icon={ArrowExpandDiagonal01Icon} size={12} strokeWidth={1.75} />
          Expand
        </button>
        <MermaidBlockActions code={props.code} svg={props.svg} />
      </div>
      <Show when={open()}>
        <Dialog
          title="Diagram"
          onDismiss={() => setOpen(false)}
          class="flex h-[min(90vh,900px)] w-[min(94vw,1200px)] max-w-none flex-col gap-2 rounded-lg p-3"
          hideHeader
        >
          <div class="flex min-h-0 flex-1 flex-col gap-2">
            <div class="flex items-center justify-between gap-2">
              <div class="text-xs font-semibold">Diagram</div>
              <div class="flex items-center gap-1">
                <MermaidBlockActions code={props.code} svg={props.svg} />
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
            <div class="min-h-0 flex-1">
              <MermaidCanvas svg={props.svg} />
            </div>
          </div>
        </Dialog>
      </Show>
    </>
  );
}

export function mountMermaidBlock(
  container: HTMLElement,
  svgWrap: HTMLElement,
  code: string,
  svg: string,
  signal: AbortSignal,
): void {
  const mount = document.createElement("div");
  mount.className = "contents";
  container.append(mount);
  const dispose = createRoot((dispose) => {
    const node = MermaidBlockIsland({ code, svg, svgWrap });
    mount.append(node as any);
    return dispose;
  });
  signal.addEventListener(
    "abort",
    () => {
      dispose();
      mount.remove();
    },
    { once: true },
  );
}
