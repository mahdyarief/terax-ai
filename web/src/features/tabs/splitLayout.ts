import type { JSX } from "@solidjs/web";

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

const FULL: JSX.CSSProperties = { position: "absolute", inset: 0 } as JSX.CSSProperties;
const PRIMARY: JSX.CSSProperties = {
  position: "absolute",
  top: 0,
  bottom: 0,
  left: 0,
  width: `calc(var(--terax-split, 50%) - ${HALF_GAP})`,
} as JSX.CSSProperties;
const SECONDARY: JSX.CSSProperties = {
  position: "absolute",
  top: 0,
  bottom: 0,
  right: 0,
  left: `calc(var(--terax-split, 50%) + ${HALF_GAP})`,
} as JSX.CSSProperties;

export function slotStyle(
  slot: SplitSlot | null,
  split: boolean,
): JSX.CSSProperties {
  if (!split || slot === null) return FULL;
  return slot === "primary" ? PRIMARY : SECONDARY;
}