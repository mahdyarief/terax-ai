import { isTauri } from "@tauri-apps/api/core";

/** The native copy still in progress: copies run in call order, and a paste waits for it. */
let pendingNativeWrite: Promise<void> | null = null;

/**
 * The native copy in progress, if any. A paste awaits it so it never reads
 * the clipboard from before the copy; it rejects when that copy failed.
 */
export function pendingClipboardWrite(): Promise<void> | null {
  return pendingNativeWrite;
}

/** Puts `text` on the system clipboard (the app's plugin in Tauri). */
export async function writeClipboardText(text: string): Promise<void> {
  if (isTauri()) {
    const write = async () => {
      const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
      await writeText(text);
    };
    // Two quick copies must not land in reverse order.
    const pending = pendingNativeWrite
      ? pendingNativeWrite.catch(() => {}).then(write)
      : write();
    pendingNativeWrite = pending;
    try {
      await pending;
    } finally {
      if (pendingNativeWrite === pending) pendingNativeWrite = null;
    }
    return;
  }
  // The copy command first: it runs inside the gesture that asked for the
  // copy, before an await can spend the user activation a phone browser needs
  // (the Clipboard API consumes it even when it then refuses). The Clipboard
  // API is the fallback for a page that has it.
  if (typeof document !== "undefined" && copyWithCommand(text)) return;
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Fall through to the unavailable error below.
    }
  }
  throw new Error("Clipboard is unavailable");
}

/**
 * The copy command, fed by a copy event rather than a selected textarea: it
 * needs neither focus nor a selection, so it also works from inside a context
 * menu that keeps focus to itself. Needs the click's user activation, so it
 * must run before the first await.
 */
function copyWithCommand(text: string): boolean {
  let fed = false;
  const onCopy = (event: ClipboardEvent) => {
    // A copy event without clipboardData could not carry the text. Claiming
    // success here would leave the old clipboard in place and the user would
    // paste that, so let the textarea fallback try instead.
    const data = event.clipboardData;
    if (!data) return;
    data.setData("text/plain", text);
    event.preventDefault();
    fed = true;
  };
  document.addEventListener("copy", onCopy, true);
  try {
    if (document.execCommand("copy") && fed) return true;
  } catch {
    // Unsupported: try the textarea below.
  } finally {
    document.removeEventListener("copy", onCopy, true);
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    document.body.removeChild(area);
  }
}
