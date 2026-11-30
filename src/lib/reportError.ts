/** A broken render loop must not fill Terax.log. */
const MAX_REPORTS = 30;
let reports = 0;

/** One line for the log: the message, and the stack's first frames. */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    const frames = (error.stack ?? "")
      .split("\n")
      .slice(1, 5)
      .map((frame) => frame.trim())
      .join(" | ");
    return frames ? `${error.message} @ ${frames}` : error.message;
  }
  return String(error);
}

/**
 * Writes an error nothing handled to Terax.log. The console is gone once the
 * page reloads, and a browser on /app has no console anyone reads.
 */
export function reportUncaught(kind: string, error: unknown): void {
  console.error(`[terax] ${kind}:`, error);
  if (reports >= MAX_REPORTS) return;
  reports += 1;
  const line = `uncaught ${kind}: ${describeError(error)}`.slice(0, 2000);
  void import("@tauri-apps/plugin-log")
    .then(({ error: logError }) => logError(line))
    .catch(() => {});
}

/** Logs errors and rejected promises that reach the window unhandled. */
export function installGlobalErrorLogging(): void {
  window.addEventListener("error", (event) => {
    // Resource load failures (an <img>) have no `error` and are handled in place.
    if (event.error != null) reportUncaught("error", event.error);
  });
  window.addEventListener("unhandledrejection", (event) =>
    reportUncaught("rejection", event.reason),
  );
}
