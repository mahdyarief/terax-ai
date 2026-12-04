import type { SpaceMeta } from "./store";
import { isHomeWindow } from "./windows";
import { loadAll } from "./store";
import { mergeSpacesByUpdatedAt } from "./sync";

export { applyDeletedSpace } from "./sync";

/**
 * The Rust store wrote a space (or the space list) to disk. Every window
 * reads the registry again, so nobody depends on the writer telling it.
 */
export const SPACE_CHANGED_EVENT = "spaces:changed";
export type SpacesChangedPayload = { spaceId: string; rev: number };
export const SPACE_DELETED_EVENT = "terax:space-deleted";

/**
 * "Bring back" is only valid from a home window (main or a browser page): a
 * space window exists to show its one space.
 */
export function reclaimHost(
  space: Pick<SpaceMeta, "view"> | undefined,
  windowLabel: string,
): string | null {
  if (!isHomeWindow(windowLabel)) return null;
  const host = space?.view ?? "main";
  return host === windowLabel ? null : host;
}

export async function loadMergedRegistry(
  remote: SpaceMeta[],
): Promise<SpaceMeta[]> {
  const { spaces } = await loadAll();
  // Where a space is shown is the store's alone (`spaces_set_view`); a
  // window's newer copy of the rest of the meta must not carry an old view.
  const views = new Map(spaces.map((s) => [s.id, s.view]));
  return mergeSpacesByUpdatedAt(spaces, remote).map((s) =>
    views.has(s.id) ? { ...s, view: views.get(s.id) } : s,
  );
}
