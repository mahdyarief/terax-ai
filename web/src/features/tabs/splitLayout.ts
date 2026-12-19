import type { CSSProperties } from "solid-js";

export type SplitSlot = "primary" | "secondary";

export function slotOf(
  id: number,
  activeId: number,
  secondaryId: number | null | undefined,
): SplitSlot | null {
  if (id === activeId) return "primary";
  if (secondaryId != null && id === secondaryId) return "secondary";
  return null;
}

const HALF_GAP = "3px";

const FULL: CSSProperties = { position: "absolute", inset: 0 } as CSSProperties;
const PRIMARY: CSSProperties = {
  position: "absolute",
  top: 0,
  bottom: 0,
  left: 0,
  width: `calc(var(--terax-split, 50%) - ${HALF_GAP})`,
} as CSSProperties;
const SECONDARY: CSSProperties = {
  position: "absolute",
  top: 0,
  bottom: 0,
  right: 0,
  left: `calc(var(--terax-split, 50%) + ${HALF_GAP})`,
} as CSSProperties;

export function slotStyle(
  slot: SplitSlot | null,
  split: boolean,
): CSSProperties {
  if (!split || slot === null) return FULL;
  return slot === "primary" ? PRIMARY : SECONDARY;
}