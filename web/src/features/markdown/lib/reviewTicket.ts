// Pass-through types for the review boundary and clipboard writes.
// The ticket is constructed by the integrator (I) from the live context;
// this module only names the shape so the editor never invents one from an
// approvalId alone.

export type Stamp = { bootId: string; rev: string };

export type ReviewTicket = {
  approvalId: string;
  runId: string;
  spaceId: string;
  paneId: string;
  ptyInstance: string;
  contentHash: string;
  base: Stamp;
};

export type FeaturePorts = {
  decide?: (ticket: ReviewTicket, approved: boolean) => Promise<void>;
  copyText?: (text: string) => Promise<boolean>;
  saveExport?: (
    path: string,
    data: Uint8Array,
  ) => Promise<string>;
};

export function isReviewTicket(value: unknown): value is ReviewTicket {
  if (!value || typeof value !== "object") return false;
  const t = value as Record<string, unknown>;
  const base = t.base as Record<string, unknown> | undefined;
  return (
    typeof t.approvalId === "string" && t.approvalId.length > 0 &&
    typeof t.runId === "string" && t.runId.length > 0 &&
    typeof t.spaceId === "string" && t.spaceId.length > 0 &&
    typeof t.paneId === "string" && t.paneId.length > 0 &&
    typeof t.ptyInstance === "string" && t.ptyInstance.length > 0 &&
    typeof t.contentHash === "string" && t.contentHash.length > 0 &&
    !!base &&
    typeof base.bootId === "string" && base.bootId.length > 0 &&
    typeof base.rev === "string" && base.rev.length > 0
  );
}

/** Success only when a non-empty payload was actually written. */
export async function copyTextChecked(
  text: string,
  ports?: FeaturePorts,
): Promise<boolean> {
  if (!text) return false;
  if (ports?.copyText) return ports.copyText(text);
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
