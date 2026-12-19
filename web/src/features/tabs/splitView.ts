export { type SplitSlot, slotOf, slotStyle } from "./splitLayout";

export type SplitState = { activeId: number; secondaryId: number | null };

export const SPLIT_MIN = 0.2;
export const SPLIT_MAX = 0.8;
export const SPLIT_DEFAULT = 0.5;

export type Tab = {
  id: number;
  kind: string;
  spaceId: string;
  title?: string;
  paneTree?: unknown;
  activeLeafId?: number;
};

function nextActiveInSpace(tabs: Tab[], closingId: number): number | null {
  const closing = tabs.find((t) => t.id === closingId);
  if (!closing) return null;
  const sameSpace = tabs.filter((t) => t.spaceId === closing.spaceId);
  if (sameSpace.length <= 1) return null;
  const idx = sameSpace.findIndex((t) => t.id === closingId);
  return (sameSpace[idx - 1] ?? sameSpace[idx + 1]).id;
}

export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return SPLIT_DEFAULT;
  return Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, ratio));
}

export function planSplitRight(
  tabs: Tab[],
  activeId: number,
  tabId: number,
): SplitState | null {
  const tab = tabs.find((t) => t.id === tabId);
  if (!tab) return null;
  if (tabId !== activeId) {
    const active = tabs.find((t) => t.id === activeId);
    if (!active || active.spaceId !== tab.spaceId) return null;
    return { activeId, secondaryId: tabId };
  }
  const left = nextActiveInSpace(tabs, tabId);
  return left === null ? null : { activeId: left, secondaryId: tabId };
}

export function reconcileSecondary(
  tabs: Tab[],
  activeId: number,
  secondaryId: number | null,
): number | null {
  if (secondaryId === null || secondaryId === activeId) return null;
  const secondary = tabs.find((t) => t.id === secondaryId);
  const active = tabs.find((t) => t.id === activeId);
  if (!secondary || !active || secondary.spaceId !== active.spaceId)
    return null;
  return secondaryId;
}

export function withSecondary(
  map: Record<string, number>,
  space: string,
  id: number | null,
): Record<string, number> {
  if (id === null) {
    if (!(space in map)) return map;
    const { [space]: _, ...rest } = map;
    return rest;
  }
  return map[space] === id ? map : { ...map, [space]: id };
}

export function recentTabIn(ids: number[], mru: readonly number[]): number {
  return mru.find((id) => ids.includes(id)) ?? ids[ids.length - 1];
}