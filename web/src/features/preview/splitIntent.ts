/** Tab ids that should mount in split mode on next render. */
export const pendingSplitTabs = new Set<number>();

/** Source line to open in the editor when a markdown tab switches view. */
export const pendingSplitLine = new Map<number, number>();
