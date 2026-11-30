/**
 * The window that can move a space back is the page itself: it owns the
 * reclaim request, the transfer marker and its toasts. Panes deep in the tree
 * only know the space id, so the page registers this once.
 */
type Handler = (spaceId: string) => void;

let handler: Handler | null = null;

export function setBringSpaceToWindowHandler(next: Handler): () => void {
  handler = next;
  return () => {
    if (handler === next) handler = null;
  };
}

/** False when this window cannot reclaim spaces (a desktop's own space window). */
export function bringSpaceToWindow(spaceId: string): boolean {
  if (!handler) return false;
  handler(spaceId);
  return true;
}
