/**
 * The folder under the pointer, for both the native OS drop and a browser's
 * HTML5 drop: the row's folder, the row's parent for a file, or the explorer
 * root when the pointer is over its empty area.
 */

import { parentDir } from "./clipboardPaste";

export type ElementAtPoint = (x: number, y: number) => Element | null;

export function dropTargetDir(
  x: number,
  y: number,
  rootPath: string | null,
  isDir: (path: string) => boolean | undefined,
  elementAtPoint: ElementAtPoint = (px, py) => document.elementFromPoint(px, py),
): string | null {
  const element = elementAtPoint(x, y) as HTMLElement | null;
  if (!element) return null;
  const row = element.closest<HTMLElement>("[data-fs-path]");
  if (row) {
    const path = row.getAttribute("data-fs-path") as string;
    return isDir(path) ? path : parentDir(path, rootPath ?? path);
  }
  if (element.closest("[data-explorer-drop]")) return rootPath;
  return null;
}
