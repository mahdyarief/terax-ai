/** Tab ids that should mount in split mode on next render. */
export const pendingSplitTabs = new Set<number>();

/** Tab ids that are currently in split mode, kept across remounts so the
 *  choice survives switching tabs (React stores markdownView on the tab). */
export const splitTabs = new Set<number>();

/** Source line to open in the editor when a markdown tab switches view. */
export const pendingSplitLine = new Map<number, number>();

/** Persisted mermaid view mode per tab id. */
export const mermaidModeTabs = new Map<number, "rendered" | "split" | "raw">();