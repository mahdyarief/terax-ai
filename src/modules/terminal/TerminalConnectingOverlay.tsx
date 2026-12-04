type Props = {
  /** Ten seconds passed with no PTY: stop spinning and offer a way out. */
  waited: boolean;
  onRetry: () => void;
  /**
   * Set when the terminal's space is hosted in another window: its PTYs moved
   * with it, so asking that window to hand them back is the real fix.
   */
  onBringBack?: () => void;
};

/**
 * Covers a terminal pane whose PTY has not been attached yet — a cold start, a
 * shell being viewed, or a resync. Without it the pane is a
 * blank canvas: nothing says "wait" and typing disappears.
 */
export function TerminalConnectingOverlay({
  waited,
  onRetry,
  onBringBack,
}: Props) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-background p-6 text-center text-sm"
    >
      {waited ? null : (
        // The same quiet bar as the boot screen, on the stepped tab-progress sweep.
        <div
          aria-hidden="true"
          className="relative h-0.5 w-24 overflow-hidden rounded-full bg-muted-foreground/25"
        >
          <div className="terax-progress-sweep absolute inset-y-0 w-1/4 rounded-full bg-muted-foreground" />
        </div>
      )}
      <p className="text-xs text-muted-foreground">Connecting terminal…</p>
      {waited ? (
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="rounded-md border px-3 py-1.5 hover:bg-accent focus-visible:outline-2"
            onClick={onBringBack ?? onRetry}
          >
            {onBringBack ? "Bring terminals back" : "Retry"}
          </button>
          {onBringBack ? (
            <button
              type="button"
              className="rounded-md px-3 py-1.5 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2"
              onClick={onRetry}
            >
              Retry
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
