/**
 * Downloading from a browser session: ask the host for a grant, then follow a
 * hidden link. A navigation lets the browser stream to disk with its own
 * progress and resume; `fetch` + a Blob would hold the whole file (or zip) in
 * the tab's memory.
 */

import type { WorkspaceEnv } from "@/modules/workspace";
import { invoke } from "@tauri-apps/api/core";

export type DownloadGrant = {
  token: string;
  /** Cosmetic: the browser's download list and "Save as" show it. */
  name: string;
  kind: "file" | "zip";
};

/** The download URL. The token decides what is sent; only `name` is cosmetic. */
export function downloadHref(token: string, name: string): string {
  return `/api/app/download/${encodeURIComponent(token)}/${encodeURIComponent(name)}`;
}

/**
 * Downloads one file, one folder, or a selection. The host answers a file as
 * itself and anything else as one zip. Only the browser runtime may call this.
 */
export async function downloadPaths(
  paths: readonly string[],
  workspace?: WorkspaceEnv,
): Promise<DownloadGrant> {
  const grant = await invoke<DownloadGrant>("fs_download_grant", {
    paths: [...paths],
    workspace,
  });
  const anchor = document.createElement("a");
  anchor.href = downloadHref(grant.token, grant.name);
  anchor.download = grant.name;
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  return grant;
}
