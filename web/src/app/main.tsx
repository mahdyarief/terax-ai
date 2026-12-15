import { installWindowErrorLogging } from "@/core/windowErrors";
import { loadTerminalFeature } from "@/features/terminal";
import "@/app/styles/globals.css";
import { App } from "@/app/App";
import { commands } from "@/core/commands";
import { migratePalette } from "@/core/migratePalette";
import { ptyReconcile } from "@/core/ptyLifecycle";
import { ThemeProvider } from "@/features/theme";
import { render } from "@solidjs/web";
import { lazy } from "solid-js";

// Toaster is deferred: it is interactive chrome, not startup-critical.
// Lazy keeps sonner out of the eager startup graph (main budget).
const Toaster = lazy(async () => {
  const m = await import("@/ui/sonner");
  return { default: m.Toaster };
});
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

declare global {
  interface Window {
    __TERAX_REMOTE__?: boolean;
    __TERAX_REMOTE_READY__?: Promise<unknown>;
  }
}

async function start(root: HTMLElement) {
  // Remote browser context: never issue native boot/discovery commands.
  // Wait for the relay runtime to be ready (no swallowed failure), then
  // fall through to render the authorized app below. A readiness failure
  // throws so the caller's catch shows a recoverable error instead of a
  // blank page from an early return.
  if (typeof window !== "undefined" && window.__TERAX_REMOTE__) {
    await window.__TERAX_REMOTE_READY__;
  }
  if (__TERAX_BENCH__) {
    const { installBenchEarly } = await import("@/features/bench");
    await installBenchEarly();
  }
  const native = isTauri();
  if (native) {
    void migratePalette().catch((error) =>
      console.error("Could not migrate palette and updater history", error),
    );
    // Boot, then reconcile. Mount is blocked on failure (the catch in the
    // caller shows a recoverable disconnected message); no shell is closed
    // or spawned here, and no eager subscription runs before reconcile.
    await commands.workspaceBoot();
    await ptyReconcile();
  }
  const terminals = native
    ? (await loadTerminalFeature()).createTerminalFeature
    : undefined;
  render(
    () => (
      <ThemeProvider mainWindow>
        <App terminals={terminals} />
        <Toaster position="bottom-right" />
      </ThemeProvider>
    ),
    root,
  );
}

installWindowErrorLogging();
const root = document.getElementById("root");
if (root) {
  void start(root)
    .catch((error: unknown) => {
      root.textContent = `Could not open workspace. ${String(error)}`;
    })
    .finally(() => {
      if (!isTauri()) return;
      const show = () => void getCurrentWindow().show().catch(console.error);
      setTimeout(show, 50);
      setTimeout(show, 500);
    });
}
