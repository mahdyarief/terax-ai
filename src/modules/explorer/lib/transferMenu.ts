/**
 * Which transfer items the explorer's context menu offers. Shown only in a
 * browser session (`/app`): the desktop already moves its own files.
 */

export type TransferTarget = { path: string; isDir: boolean } | null;

/** Uploads go to a folder: the target itself, its parent for a file, or the
 * explorer root for the empty area. */
export function uploadTargetDir(
  rootPath: string | null,
  target: TransferTarget,
  parent: (path: string, root: string) => string,
): string | null {
  if (!rootPath) return null;
  if (!target) return rootPath;
  return target.isDir ? target.path : parent(target.path, rootPath);
}

/** What the Download item offers: one file as itself, a folder or a
 * multi-selection as one zip. Nothing on the desktop. */
export function downloadMenuItem(
  remote: boolean,
  target: TransferTarget,
  batch: boolean,
): "file" | "zip" | null {
  if (!remote || !target) return null;
  return batch || target.isDir ? "zip" : "file";
}

/** Upload items are only offered on a folder or the empty area, and only in
 * the browser runtime. */
export function showsUploadItems(
  remote: boolean,
  target: TransferTarget,
): boolean {
  if (!remote) return false;
  return target === null || target.isDir;
}
