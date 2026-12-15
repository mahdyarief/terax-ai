import { commands as chatCommands } from "@/core/chatBindings";
import {
  commands,
  type QueuedEdit_Serialize,
  type WorkspaceEnv,
} from "@/core/commands";
import type { CompletionRequest } from "@/features/editor";
import type { ReviewDecidePort } from "@/features/agents";

type NativeReview = {
  id: string;
  sessionId: string;
} & ({ kind: "approval" } | { kind: "plan"; workspace?: WorkspaceEnv });

type IntegrationCommands = Pick<
  typeof commands & typeof chatCommands,
  | "aiGenerateCommitMessage"
  | "aiCompleteInline"
  | "aiCancelInline"
  | "aiApprovalDecision"
  | "workspaceCommand"
>;

const validId = (id: string) => /^[a-zA-Z0-9_-]{1,128}$/.test(id);

export function createNativeAiIntegrations(
  native: IntegrationCommands = { ...commands, ...chatCommands },
  reviewDecide?: ReviewDecidePort,
) {
  const integrations = {
    generateCommitMessage(
      repoRoot: string,
      workspace?: WorkspaceEnv,
      modelId?: string,
    ) {
      return native.aiGenerateCommitMessage(
        repoRoot,
        modelId ?? null,
        workspace ?? null,
      );
    },

    inlineCompletion(workspace?: WorkspaceEnv) {
      return async (request: CompletionRequest, signal: AbortSignal) => {
        if (!request.filename || signal.aborted) return "";
        const requestId = crypto.randomUUID();
        const cancel = () => {
          void native.aiCancelInline(requestId).catch(() => {});
        };
        signal.addEventListener("abort", cancel, { once: true });
        try {
          const text = await native.aiCompleteInline({
            requestId,
            path: request.filename,
            prefix: request.prefix,
            suffix: request.suffix,
            language: request.language,
            indentUnit: request.indentUnit,
            workspace: workspace ?? null,
          });
          return signal.aborted ? "" : text;
        } catch (error) {
          if (signal.aborted) return "";
          throw error;
        } finally {
          signal.removeEventListener("abort", cancel);
        }
      };
    },

    async reviewEdit(review: NativeReview, approved: boolean): Promise<void> {
      if (review.kind === "approval") {
        await native.aiApprovalDecision(review.sessionId, review.id, approved);
        return;
      }
      if (!reviewDecide) {
        // Reviewed writes require the backend review port. The legacy
        // plan-decision fallback is retired: it wrote without the
        // ticket checks (stamp, lease generation, content hash).
        throw new Error("Review port is unavailable");
      }
      // Ticket identity (approval/run/space/pane/PTY/digests/base) is
      // minted by the backend dispatcher; the frontend supplies only the
      // run id and the approval choice. App.tsx injects the real
      // `agent_review_decide` port, which completes and revalidates it.
      const ticket = await reviewTicketFor(review);
      await reviewDecide(ticket, approved);
    },

    reviewedWrites(
      workspaceForSpace: (spaceId: string) => WorkspaceEnv | undefined,
    ) {
      return {
        async open(
          spaceId: string,
          sessionId: string,
          edit: QueuedEdit_Serialize,
        ) {
          if (
            !workspaceForSpace(spaceId) ||
            !validId(sessionId) ||
            !validId(edit.id)
          ) {
            throw new Error("Invalid workspace or queued edit");
          }
          await native.workspaceCommand({
            kind: "openTab",
            spaceId,
            activate: true,
            tab: {
              kind: "aiDiff",
              path: edit.path,
              originalContent: edit.originalContent,
              proposedContent: edit.proposedContent,
              approvalId: `plan:${sessionId}:${edit.id}:${encodeURIComponent(spaceId)}`,
              isNewFile: edit.isNewFile,
            },
          });
        },

        async decide(approvalId: string, approved: boolean) {
          const [kind, sessionId, id, space, ...extra] = approvalId.split(":");
          if (
            kind !== "plan" ||
            !validId(sessionId ?? "") ||
            !validId(id ?? "") ||
            !space ||
            extra.length
          ) {
            throw new Error("Invalid queued edit reference");
          }
          const workspace = workspaceForSpace(decodeURIComponent(space));
          if (!workspace)
            throw new Error("The review workspace is unavailable");
          await integrations.reviewEdit(
            { kind, sessionId, id, workspace },
            approved,
          );
          await native.workspaceCommand({
            kind: "setAiDiffStatus",
            approvalId,
            status: approved ? "approved" : "rejected",
          });
        },
      };
    },
  };
  return integrations;
}

/**
 * Builds the frozen review ticket a plan decision carries. Identity is
 * minted by the backend dispatcher (run/space/pane/PTY/digest/base); the
 * frontend supplies only run and approval ids. A ticket with an empty
 * identity field is refused here and again in Rust `validate_review`, so
 * the legacy empty-ticket fallback can never write. Callers inject the
 * real `agent_review_decide` port (App.tsx) for complete tickets.
 */
async function reviewTicketFor(
  review: Extract<NativeReview, { kind: "plan" }>,
): Promise<Parameters<ReviewDecidePort>[0]> {
  if (!review.id || !review.sessionId) {
    throw new Error("Review ticket is incomplete");
  }
  return {
    approvalId: review.id,
    runId: review.sessionId,
    spaceId: "",
    paneId: "",
    ptyInstance: "",
    contentHash: "",
    base: { bootId: "", rev: "0" } as never,
    // Passthrough for the injected port only; the backend dispatcher
    // revalidates identity from trusted state and ignores extras.
    workspace: review.workspace ?? null,
  } as Parameters<ReviewDecidePort>[0];
}

export const nativeAiIntegrations = createNativeAiIntegrations();
