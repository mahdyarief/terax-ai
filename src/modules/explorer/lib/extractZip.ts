import type { WorkspaceEnv } from "@/modules/workspace";
import { invoke } from "@tauri-apps/api/core";
import { toast } from "sonner";

export function isZipPath(path: string): boolean {
  return /\.zip$/i.test(path);
}

/** Unpacks `archive` into a new folder beside it; resolves to that folder, or null on failure. */
export async function extractZip(
  archive: string,
  root: string,
  workspace: WorkspaceEnv,
): Promise<string | null> {
  const id = toast.loading("Extracting…");
  try {
    const folder = await invoke<string>("fs_extract_zip", {
      archive,
      root,
      workspace,
    });
    toast.success("Extracted", {
      id,
      description: folder.split(/[\\/]/).pop(),
    });
    return folder;
  } catch (error) {
    toast.error("Couldn't extract the archive", {
      id,
      description: String(error),
    });
    return null;
  }
}
