import type { QueuedEdit_Serialize, Stamp } from "@/core/commands";

/**
 * Frozen review-ticket type (brief §Review gate). The ticket binds one
 * queued edit to its run, pane, PTY instance, canonical path digests and
 * workspace base stamp. D's dispatcher (`agent_review_decide`, registered
 * by I) consumes it once and revalidates before any write; the frontend
 * never writes from a diff or a stale dialog callback.
 */
export type ReviewTicket = {
  approvalId: string;
  runId: string;
  spaceId: string;
  paneId: string;
  ptyInstance: string;
  contentHash: string;
  base: Stamp;
};

export type ReviewDecidePort = (
  ticket: ReviewTicket,
  approved: boolean,
) => Promise<void>;

/** SHA-256 hex digest of UTF-8 text, matching the Rust `sha2` digests. */
export async function contentHashOf(content: string): Promise<string> {
  const bytes = new TextEncoder().encode(content);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * Builds a ticket for one queued edit. `hash` is the digest of the exact
 * proposed content the user is reviewing (`edit.proposedContent`); the
 * original (before) digest is checked again by the backend against the
 * live file before writing.
 */
export async function reviewTicketForEdit(args: {
  approvalId: string;
  runId: string;
  spaceId: string;
  paneId: string;
  ptyInstance: string;
  edit: QueuedEdit_Serialize;
  base: Stamp;
  proposedContent?: string;
}): Promise<ReviewTicket> {
  const content = args.proposedContent ?? args.edit.proposedContent;
  return {
    approvalId: args.approvalId,
    runId: args.runId,
    spaceId: args.spaceId,
    paneId: args.paneId,
    ptyInstance: args.ptyInstance,
    contentHash: await contentHashOf(content),
    base: args.base,
  };
}

/**
 * The mock port used until I publishes `web/src/core/featureContracts.ts`
 * and registers `agent_review_decide`: records decisions in memory only,
 * never writes. Replace with the real dispatcher via type-only import.
 */
export function createMockReviewDecidePort(): {
  decide: ReviewDecidePort;
  calls: Array<{ ticket: ReviewTicket; approved: boolean }>;
} {
  const calls: Array<{ ticket: ReviewTicket; approved: boolean }> = [];
  const seen = new Set<string>();
  return {
    calls,
    async decide(ticket, approved) {
      if (seen.has(ticket.approvalId)) {
        throw new Error("review ticket already decided");
      }
      seen.add(ticket.approvalId);
      calls.push({ ticket, approved });
    },
  };
}
