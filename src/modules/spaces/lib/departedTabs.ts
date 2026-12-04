/**
 * Tabs this window handed to another window in a live move. They are not
 * closed in the spaces store (the receiving window moves them), and a store
 * change never brings them back here. A rollback re-attaches them, which
 * clears them again. No imports, so `useTabs` can mark them without a cycle.
 */
export const departedTabIds = new Set<number>();

export function markTabsDeparted(ids: Iterable<number>): void {
  for (const id of ids) departedTabIds.add(id);
}

export function clearTabsDeparted(ids: Iterable<number>): void {
  for (const id of ids) departedTabIds.delete(id);
}
