import { writeClipboardText } from "@/lib/clipboard";
import { isRemoteRuntime } from "@/lib/remoteRuntime";
import { revealItemInDir } from "@tauri-apps/plugin-opener";

/** Copy Path and friends: says so when the copy failed instead of doing nothing. */
export async function copyToClipboard(text: string): Promise<void> {
  try {
    await writeClipboardText(text);
  } catch (error) {
    const { toast } = await import("sonner");
    toast.error("Couldn't copy to the clipboard", {
      description: error instanceof Error ? error.message : String(error),
    });
  }
}

export function relativePath(rootPath: string, path: string): string {
  // Windows paths use either slash; a root may end in one (`C:\`).
  const root = rootPath.replace(/[\\/]+$/, "");
  if (path === rootPath || path === root) return ".";
  const sep = path.charAt(root.length);
  if (path.startsWith(root) && (sep === "/" || sep === "\\"))
    return path.slice(root.length + 1);
  return path;
}

export async function revealInFinder(path: string): Promise<void> {
  if (isRemoteRuntime()) return;
  try {
    await revealItemInDir(path);
  } catch (e) {
    console.error("revealItemInDir failed:", e);
  }
}
