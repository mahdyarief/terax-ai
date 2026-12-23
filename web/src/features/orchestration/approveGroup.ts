import { errorMessage } from "@/core/errorMessage";
import type { Member, WorkerRequest, WorkerResult } from "./WorkerPanel";

type Scope = {
  spaceId: string;
  activationEpoch: number;
  bootId: string;
};

export type ApproveOutcome =
  | {
      outcome: "approved";
      result: WorkerResult;
      requestId: string;
      approvalId: string;
    }
  | {
      outcome: "changed";
      result: WorkerResult;
      members: Member[];
      requestId: string;
      approvalId: string;
    }
  | {
      outcome: "stale";
      requestId: string;
      approvalId?: string;
      claimed?: Member[];
    }
  | {
      outcome: "stale_context";
      requestId: string;
    };

export const ALLOW_AT_ONCE = 3;
export const ALLOW_TOTAL = 10;

/** Plain words for a failed decision, never an internal code. */
export function errorText(error: unknown): string {
  const message = errorMessage(error);
  const code =
    typeof error === "object" && error !== null
      ? (error as { code?: unknown }).code
      : undefined;
  if (message === "launch_failed" || code === "launch_failed")
    return "The task did not start. Open the task in Agents and try again.";
  if (message === "stale_context" || code === "stale_context")
    return "This task changed meanwhile. Choose again.";
  return message;
}

function isStaleContext(error: unknown) {
  if (errorMessage(error) === "stale_context") return true;
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "stale_context"
  );
}

/** getRandomValues also works on HTTP LAN clients without randomUUID. */
export const newRequestId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");

/** Host to panel only fields are never sent back. */
export const withoutShown = ({
  command: _command,
  conversation: _conversation,
  previous: _previous,
  ...member
}: Member): Member => member;

const REVIEW_FIELDS = [
  "provider",
  "model",
  "command",
  "title",
  "brief",
  "role",
  "skills",
  "taskSkills",
  "conversation",
  "previous",
  "task",
] as const;

function fieldValue(member: Member, field: (typeof REVIEW_FIELDS)[number]) {
  const value = member[field];
  if (field === "skills" || field === "taskSkills")
    return Array.isArray(value) ? value : [];
  return value ?? null;
}

/** Whether the reserve reply is still the content that was shown. */
export function sameReview(shown: Member[], reserved: Member[]): boolean {
  if (shown.length !== reserved.length) return false;
  return shown.every((member, i) =>
    REVIEW_FIELDS.every(
      (field) =>
        JSON.stringify(fieldValue(member, field)) ===
        JSON.stringify(fieldValue(reserved[i], field)),
    ),
  );
}

type Args = {
  send: (request: WorkerRequest) => Promise<WorkerResult>;
  scope: Scope;
  ids: string[];
  shown: Member[];
  requestId: string;
  approvalId?: string;
  claimed?: Member[];
  allow: boolean;
  isCurrent: () => boolean;
  onDraft: (members: Member[]) => void;
  onAllow?: (result: WorkerResult) => void;
  onReserved?: (
    result: WorkerResult,
    requestId: string,
    approvalId: string,
  ) => void;
  withdraw: (requestId: string, approvalId: string) => void;
};

/**
 * claimProposals, reserve, compare against what was shown, approve.
 * A changed review is returned instead of approved; the slots stay reserved.
 */
export async function approveGroup(args: Args): Promise<ApproveOutcome> {
  const send = (request: { kind: string } & Record<string, unknown>) =>
    args.send({ ...args.scope, ...request } as WorkerRequest);
  if (args.approvalId) {
    const approved = await send({
      kind: "approve",
      members: args.shown.map(withoutShown),
      requestId: args.requestId,
      approvalId: args.approvalId,
    });
    return {
      outcome: "approved",
      result: approved,
      requestId: args.requestId,
      approvalId: args.approvalId,
    };
  }
  if (args.allow) {
    let result: WorkerResult;
    try {
      result = await send({
        kind: "allowSession",
        ids: args.ids,
        commands: args.shown.map((member) => member.command ?? ""),
        atOnce: ALLOW_AT_ONCE,
        total: ALLOW_TOTAL,
      });
    } catch (e) {
      if (isStaleContext(e))
        return { outcome: "stale_context", requestId: args.requestId };
      throw e;
    }
    args.onAllow?.(result);
  }
  let claimed = args.claimed;
  if (!claimed) {
    const result = await send({ kind: "claimProposals", ids: args.ids });
    const members = result.members?.map(withoutShown);
    if (!members?.length) throw new Error("No proposals returned");
    args.onDraft(members);
    if (!args.isCurrent())
      return {
        outcome: "stale",
        requestId: args.requestId,
        claimed: members,
      };
    claimed = members;
  }
  const reserved = await send({
    kind: "reserve",
    requestId: args.requestId,
    members: claimed,
  });
  const approvalId = reserved.approvalId;
  if (!approvalId) throw new Error("No approval returned");
  if (!args.isCurrent()) {
    args.withdraw(args.requestId, approvalId);
    return {
      outcome: "stale",
      requestId: args.requestId,
      approvalId,
      claimed,
    };
  }
  args.onReserved?.(reserved, args.requestId, approvalId);
  if (reserved.members && !sameReview(args.shown, reserved.members)) {
    return {
      outcome: "changed",
      result: reserved,
      members: reserved.members,
      requestId: args.requestId,
      approvalId,
    };
  }
  const members = reserved.members
    ? reserved.members.map(withoutShown)
    : claimed;
  const approved = await send({
    kind: "approve",
    members,
    requestId: args.requestId,
    approvalId,
  });
  return {
    outcome: "approved",
    result: approved,
    requestId: args.requestId,
    approvalId,
  };
}
