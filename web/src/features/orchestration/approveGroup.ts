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

const ERROR_TEXT: Record<string, string> = {
  no_context: "This terminal is not connected right now. Try again.",
  unsupported:
    "This version of Terax cannot do that yet. Update and try again.",
  invalid_params: "That request could not be sent. Try again.",
  permission_denied: "You do not have permission to do that here.",
  stale_context: "This task changed meanwhile. Choose again.",
  not_found: "That task or worker is no longer there. Check the list again.",
  ambiguous_name: "Two workers share that name. Rename one first.",
  too_large: "The result is too large to show here.",
  unknown_role: "That role is not set up. Check Team settings.",
  unknown_agent: "That agent is not set up. Check the agent settings.",
  provider_mismatch: "That agent does not match the role.",
  model_not_allowed: "That model is not allowed for this agent.",
  model_unsupported: "This agent does not accept that model.",
  unsupported_command: "That command is not allowed. Check Team settings.",
  provider_command: "That agent has no usable command. Check Team settings.",
  queue_full: "Too many open tasks or requests. Close some tasks first.",
  rate_limited: "Too many changes in a minute. Wait a moment and try again.",
  request_conflict:
    "That request was already used for something else. Try again.",
  task_closed: "This task was closed by a person. Reopen it first.",
  worker_running:
    "A worker is still running on this task. Stop the worker first.",
  note_required: "Write a note before choosing Needs you.",
  frontend_not_ready: "Terax is still loading. Try again in a moment.",
  frontend_unavailable: "Terax is not reachable right now. Try again.",
  frontend_error: "Terax could not show that. Try again.",
  frontend_timeout:
    "Terax did not answer in time. Check the list, then try again.",
  timeout: "Terax did not answer in time. Check the list, then try again.",
  unknown: "Terax did not answer in time. Check the list, then try again.",
  server_busy: "Terax is busy right now. Try again in a moment.",
  busy: "Terax is busy right now. Try again in a moment.",
  server_unavailable: "Terax is starting. Try again in a moment.",
  launch_failed:
    "The task did not start. Open the task in Agents and try again.",
  approval_in_flight: "A start is already waiting for an answer.",
  partial_approval:
    "Some workers started before it failed. Check the worker list.",
  orchestration_disabled: "Agents are off for this Space. Turn them on first.",
  coordinator_running: "A coordinator is already running in this Space.",
  prompt_too_large: "The text is too long to send. Shorten it and try again.",
  team_revision: "The team settings changed meanwhile. Reload and try again.",
  revision_overflow: "This task changed too often. Start a new one.",
  invalid_request: "That request was not understood. Try again.",
  spawn_not_recorded:
    "The start was not recorded. Check the worker list and try again.",
};
const CODE_PATTERN = /^[a-z][a-z0-9_]*$/;

/** Plain words for a failed decision, never an internal code. */
export function errorText(error: unknown): string {
  const message = errorMessage(error);
  const raw =
    typeof error === "object" &&
    error !== null &&
    typeof (error as { code?: unknown }).code === "string"
      ? (error as { code: string }).code
      : CODE_PATTERN.test(message)
        ? message
        : undefined;
  if (raw === undefined) return message;
  return ERROR_TEXT[raw] ?? "That did not work. Try again.";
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

/** The keys of the host's Member, and nothing else, are sent back. */
export const SENT_KEYS = [
  "provider",
  "title",
  "model",
  "tabName",
  "brief",
  "role",
  "skills",
  "taskSkills",
  "origin",
  "task",
] as const;

/** Host to panel only fields (command, conversation, previous, tools) are never sent back. */
export const withoutShown = (member: Member): Member => {
  const sent: Record<string, unknown> = {};
  for (const key of SENT_KEYS) {
    const value = member[key];
    if (value !== undefined) sent[key] = value;
  }
  return sent as Member;
};

const REVIEW_FIELDS = [
  ...SENT_KEYS,
  "command",
  "tools",
  "conversation",
  "previous",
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
