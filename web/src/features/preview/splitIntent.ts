// Tracks tab ids that should open in split mode after switching from the
// rendered markdown view. Split is client-side state, so the intent is carried
// across the server round-trip here instead of through the tab model.
export const pendingSplitTabs = new Set<number>();
