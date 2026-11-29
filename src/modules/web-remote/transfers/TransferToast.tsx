import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatTransfer } from "./format";

export type TransferStatus =
  | "uploading"
  | "copying"
  | "done"
  | "error"
  | "cancelled";

type Props = {
  name: string;
  done: number;
  total: number;
  startedAt: number;
  now: number;
  status: TransferStatus;
  /** Where it landed, or why it failed. */
  message?: string;
  onCancel: () => void;
  onDismiss: () => void;
};

/** One transfer's progress: name, bytes, speed, time left, and Cancel. */
export function TransferToast({
  name,
  done,
  total,
  startedAt,
  now,
  status,
  message,
  onCancel,
  onDismiss,
}: Props) {
  const running = status === "uploading" || status === "copying";
  const percent = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  const detail =
    status === "copying"
      ? `${formatTransfer({ done, total, startedAt, now })} · Copying to the server…`
      : formatTransfer({ done, total, startedAt, now });
  return (
    <div
      role="status"
      aria-live="polite"
      className="pointer-events-auto fixed bottom-3 right-3 z-50 w-72 rounded-md border border-border/70 bg-card/95 p-3 text-[12px] text-foreground shadow-lg"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate font-medium" title={name}>
            {name}
          </div>
          <div className="text-muted-foreground">
            {status === "done"
              ? "Done"
              : status === "cancelled"
                ? "Cancelled"
                : status === "error"
                  ? "Failed"
                  : detail}
          </div>
        </div>
        {running ? (
          <Button
            variant="ghost"
            size="sm"
            className="h-6 shrink-0 px-1.5 text-[11px]"
            onClick={onCancel}
          >
            Cancel
          </Button>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            className="h-6 shrink-0 px-1.5 text-[11px]"
            onClick={onDismiss}
          >
            Close
          </Button>
        )}
      </div>
      {(running || status === "error") && (
        <div className="mt-2 h-1 overflow-hidden rounded-full bg-muted">
          <div
            className={cn(
              "h-full rounded-full transition-[width]",
              status === "error" ? "bg-destructive" : "bg-primary",
            )}
            style={{ width: `${percent}%` }}
          />
        </div>
      )}
      {message && (
        <div className="mt-1 truncate text-[11px] text-muted-foreground" title={message}>
          {message}
        </div>
      )}
    </div>
  );
}
