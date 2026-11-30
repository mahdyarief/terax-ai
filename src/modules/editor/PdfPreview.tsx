import { Button } from "@/components/ui/button";
import { Pdf01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { canRenderPdfInline } from "./lib/mediaPreview";

type Props = {
  src: string;
  /** File name for the frame title and the fallback card. */
  name: string;
};

/**
 * An iframe is the only inline PDF path and it needs the browser's own viewer.
 * Chrome on Android has none, so there the frame shows a blocked-content page
 * instead of the document; offer the file instead of framing it.
 */
export function PdfPreview({ src, name }: Props) {
  if (!canRenderPdfInline(navigator)) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <HugeiconsIcon
          icon={Pdf01Icon}
          className="size-10 text-muted-foreground"
          aria-hidden="true"
        />
        <p className="max-w-sm text-sm break-all">{name}</p>
        <p className="max-w-sm text-xs text-muted-foreground">
          This browser cannot show PDFs inline. Open the file in a new tab to
          view or download it.
        </p>
        <Button asChild size="sm">
          <a href={src} target="_blank" rel="noopener noreferrer">
            Open PDF
          </a>
        </Button>
      </div>
    );
  }
  return (
    <iframe src={src} className="w-full h-full border-none" title={name} />
  );
}
