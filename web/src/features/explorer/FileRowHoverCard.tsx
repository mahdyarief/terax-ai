const ELLIPSIS = "\u2026";

export function truncateMiddle(value: string, maxChars: number): string {
  if (maxChars <= 0) return "";
  if (value.length <= maxChars) return value;
  if (maxChars === 1) return ELLIPSIS;
  const keep = maxChars - 1;
  const head = Math.ceil(keep / 2);
  const tail = keep - head;
  return tail > 0
    ? `${value.slice(0, head)}${ELLIPSIS}${value.slice(-tail)}`
    : `${value.slice(0, head)}${ELLIPSIS}`;
}

type GitStatusCode = "M" | "A" | "D" | "U" | "R";

const GIT_STATUS_LABEL: Record<GitStatusCode, string> = {
  M: "Modified",
  A: "Added",
  D: "Deleted",
  U: "Untracked",
  R: "Renamed",
};

export function gitStatusLabel(
  code: GitStatusCode | null | undefined,
): string | null {
  return code ? GIT_STATUS_LABEL[code] : null;
}