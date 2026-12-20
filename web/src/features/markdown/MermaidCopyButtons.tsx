import { Icon } from "@/ui/Icon";
import { Button } from "@/ui/button";
import { Copy01Icon } from "@hugeicons/core-free-icons";
import { createSignal } from "solid-js";
import {
  copyMermaidPng,
  copySvgToClipboard,
  downloadMermaidPng,
  errorText,
} from "./lib/mermaidCopy";
import { toast } from "@/ui/toast";

export function MermaidCopyButtons(props: {
  code: string;
  svg?: string;
  busy?: boolean;
  onBusyChange?: (busy: boolean) => void;
}) {
  const [pngBusy, setPngBusy] = createSignal(false);
  const [svgBusy, setSvgBusy] = createSignal(false);
  const busy = () => props.busy || pngBusy() || svgBusy();

  const copyPng = async () => {
    if (busy()) return;
    setPngBusy(true);
    props.onBusyChange?.(true);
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
      setPngBusy(false);
      props.onBusyChange?.(false);
    }
  };

  const copySvg = async () => {
    if (busy() || !props.svg) return;
    setSvgBusy(true);
    props.onBusyChange?.(true);
    try {
      await copySvgToClipboard(props.svg);
      toast.success("Copied as SVG");
    } catch (error) {
      toast.error("Failed to copy", { description: errorText(error) });
    } finally {
      setSvgBusy(false);
      props.onBusyChange?.(false);
    }
  };

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy()}
        onClick={() => void copyPng()}
        title="Copy PNG"
        aria-label="Copy diagram as PNG"
      >
        <Icon icon={Copy01Icon} size={12} strokeWidth={1.75} />
        PNG
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy() || !props.svg}
        onClick={() => void copySvg()}
        title="Copy SVG"
        aria-label="Copy diagram as SVG"
      >
        <Icon icon={Copy01Icon} size={12} strokeWidth={1.75} />
        SVG
      </Button>
    </>
  );
}
