import { commands } from "@/core/commands";
import { checkReadable } from "@/core/pathReadPolicy";
import type { ChatMessage } from "@/features/chat/turnView";
import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  type Accessor,
} from "solid-js";

export type DiffOpenInput = {
  path: string;
  originalContent: string;
  proposedContent: string;
  approvalId: string;
  isNewFile: boolean;
};

export type AgentRunStatus =
  | "idle"
  | "thinking"
  | "streaming"
  | "awaiting-approval"
  | "error";

export type AgentRunBridgePatch = {
  status: AgentRunStatus;
  approvalsPending: number;
  step?: string | null;
  error?: string | null;
};

export type AgentRunBridgeProps = {
  sessionId?: string | null | Accessor<string | null>;
  messages?: ChatMessage[] | Accessor<ChatMessage[]>;
  status?: string | Accessor<string>;
  approvalsPending?: number | Accessor<number>;
  cwd?: string | null | Accessor<string | null>;
  openMini?: () => void;
  patchAgentMeta?: (patch: AgentRunBridgePatch) => void;
  persistMessages?: (sessionId: string, messages: ChatMessage[]) => void;
  setApprovalResponder?: (
    responder: ((id: string, approved: boolean) => void) | null,
  ) => void;
  onApprovalDecision?: (
    sessionId: string,
    approvalId: string,
    approved: boolean,
  ) => Promise<void>;
  openAiDiffTab?: (input: DiffOpenInput) => number | null;
  closeAiDiffTab?: (approvalId: string) => void;
};

type EditOp = { old_string: string; new_string: string; replace_all?: boolean };

type ToolPartLike = {
  type?: string;
  state?: string;
  approval?: { id?: string };
  input?: Record<string, unknown>;
  toolCallId?: string;
};

function read<T>(value: T | Accessor<T> | undefined): T | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "function") return (value as Accessor<T>)();
  return value;
}

function resolvePath(path: string, cwd: string | null): string {
  if (/^(?:[/\\]|[a-zA-Z]:)/.test(path)) return path;
  if (!cwd) return path;
  return `${cwd.replace(/[/\\]$/, "")}/${path}`;
}

function applyEditsLocally(
  original: string,
  edits: EditOp[],
): { ok: true; content: string } | { ok: false } {
  let content = original;
  for (const e of edits) {
    if (e.old_string === e.new_string || e.old_string.length === 0) {
      return { ok: false };
    }
    if (e.replace_all) {
      if (!content.includes(e.old_string)) return { ok: false };
      content = content.split(e.old_string).join(e.new_string);
    } else {
      const first = content.indexOf(e.old_string);
      if (first === -1) return { ok: false };
      const second = content.indexOf(e.old_string, first + 1);
      if (second !== -1) return { ok: false };
      content =
        content.slice(0, first) +
        e.new_string +
        content.slice(first + e.old_string.length);
    }
  }
  return { ok: true, content };
}

function extractFileMutation(part: ToolPartLike): {
  state: string;
  approvalId: string | null;
  path: string;
  derive:
    | { kind: "literal"; content: string }
    | { kind: "edits"; edits: EditOp[] };
} | null {
  const state = part.state ?? "";
  const approvalId = part.approval?.id ?? null;
  const type = part.type;

  if (type === "tool-write_file") {
    const input = part.input ?? {};
    const path = typeof input.path === "string" ? input.path : "";
    const content = typeof input.content === "string" ? input.content : "";
    if (!path) return null;
    return {
      state,
      approvalId,
      path,
      derive: { kind: "literal", content },
    };
  }
  if (type === "tool-edit") {
    const input = part.input ?? {};
    const path = typeof input.path === "string" ? input.path : "";
    const oldStr = typeof input.old_string === "string" ? input.old_string : "";
    const newStr = typeof input.new_string === "string" ? input.new_string : "";
    if (!path) return null;
    return {
      state,
      approvalId,
      path,
      derive: {
        kind: "edits",
        edits: [
          {
            old_string: oldStr,
            new_string: newStr,
            replace_all: Boolean(input.replace_all),
          },
        ],
      },
    };
  }
  if (type === "tool-multi_edit") {
    const input = part.input ?? {};
    const path = typeof input.path === "string" ? input.path : "";
    if (!path || !Array.isArray(input.edits)) return null;
    const edits: EditOp[] = (input.edits as Record<string, unknown>[])
      .map((e) => ({
        old_string: typeof e.old_string === "string" ? e.old_string : "",
        new_string: typeof e.new_string === "string" ? e.new_string : "",
        replace_all: Boolean(e.replace_all),
      }))
      .filter((e) => e.old_string.length > 0);
    if (edits.length === 0) return null;
    return { state, approvalId, path, derive: { kind: "edits", edits } };
  }
  return null;
}

export function AgentRunBridge(props: AgentRunBridgeProps) {
  const sessionId = createMemo(() => read(props.sessionId) ?? null);
  const messages = createMemo(() => read(props.messages) ?? []);
  const status = createMemo(() => read(props.status) ?? "idle");
  const cwd = createMemo(() => read(props.cwd) ?? null);

  const approvalsPending = createMemo(() => {
    const explicit = read(props.approvalsPending);
    if (typeof explicit === "number") return explicit;
    let n = 0;
    for (const m of messages()) {
      if (m.role !== "assistant") continue;
      for (const p of m.parts as ToolPartLike[]) {
        if (p.state === "approval-requested") n++;
      }
    }
    return n;
  });

  // Expose approval responder.
  createEffect(
    () => [sessionId(), props.setApprovalResponder] as const,
    () => {
      const id = sessionId();
      const responder = props.setApprovalResponder;
      if (!id || !responder) return;
      responder((approvalId, approved) => {
        if (props.onApprovalDecision) {
          void props.onApprovalDecision(id, approvalId, approved);
        }
      });
      onCleanup(() => responder(null));
    },
  );

  // Persist messages on change.
  createEffect(
    () => [sessionId(), messages()] as const,
    () => {
      const id = sessionId();
      if (!id || !props.persistMessages) return;
      props.persistMessages(id, messages());
    },
  );

  // Patch agent meta + auto-open mini.
  createEffect(
    () => [sessionId(), approvalsPending(), status()] as const,
    () => {
      const runStatus: AgentRunStatus =
        approvalsPending() > 0
          ? "awaiting-approval"
          : status() === "submitted"
            ? "thinking"
            : status() === "streaming"
              ? "streaming"
              : status() === "error"
                ? "error"
                : "idle";
      props.patchAgentMeta?.({
        status: runStatus,
        approvalsPending: approvalsPending(),
        step: runStatus === "idle" || runStatus === "error" ? null : undefined,
        error: runStatus === "idle" ? null : undefined,
      });
      if (approvalsPending() > 0) props.openMini?.();
    },
  );

  // Diff tab management.
  const [opened, setOpened] = createSignal<Set<string>>(new Set());
  const [fingerprint, setFingerprint] = createSignal("");

  createEffect(
    () => [sessionId(), messages(), cwd()] as const,
    () => {
      const id = sessionId();
      if (!id) return;
      const currentFingerprint = messages()
        .flatMap((m) =>
          m.role === "assistant"
            ? (m.parts as ToolPartLike[]).filter(
                (p) =>
                  p.type === "tool-write_file" ||
                  p.type === "tool-edit" ||
                  p.type === "tool-multi_edit",
              )
            : [],
        )
        .map((p) => `${p.approval?.id ?? ""}:${p.state ?? ""}`)
        .join("|");

      if (currentFingerprint === fingerprint()) return;
      setFingerprint(currentFingerprint);

      const pending: Array<{
        approvalId: string;
        path: string;
        derive:
          | { kind: "literal"; content: string }
          | { kind: "edits"; edits: EditOp[] };
      }> = [];
      const toClose = new Set<string>();

      for (const m of messages()) {
        if (m.role !== "assistant") continue;
        for (const part of m.parts as ToolPartLike[]) {
          const info = extractFileMutation(part);
          if (!info || !info.approvalId) continue;
          if (info.state === "approval-requested") {
            if (!opened().has(info.approvalId)) {
              pending.push({
                approvalId: info.approvalId,
                path: info.path,
                derive: info.derive,
              });
            }
          } else if (
            info.state === "approval-responded" ||
            info.state === "output-available" ||
            info.state === "output-error"
          ) {
            if (opened().has(info.approvalId)) toClose.add(info.approvalId);
          }
        }
      }

      for (const approvalId of toClose) {
        setOpened((prev) => {
          const next = new Set(prev);
          next.delete(approvalId);
          return next;
        });
        props.closeAiDiffTab?.(approvalId);
      }

      if (pending.length === 0) return;

      let cancelled = false;
      void (async () => {
        for (const p of pending) {
          if (cancelled) return;
          setOpened((prev) => {
            const next = new Set(prev);
            next.add(p.approvalId);
            return next;
          });

          const abs = resolvePath(p.path, cwd());
          const safety = checkReadable(abs);
          let originalContent = "";
          let isNewFile = false;
          if (safety.ok) {
            try {
              const result = await commands.fsReadFile(abs, null, false);
              if (result.kind === "text") {
                originalContent = result.content;
              }
            } catch {
              isNewFile = true;
            }
          }
          if (cancelled) return;

          let proposed = "";
          if (p.derive.kind === "literal") {
            proposed = p.derive.content;
          } else {
            const r = applyEditsLocally(originalContent, p.derive.edits);
            if (!r.ok) continue;
            proposed = r.content;
          }

          props.openAiDiffTab?.({
            path: abs,
            originalContent,
            proposedContent: proposed,
            approvalId: p.approvalId,
            isNewFile,
          });
        }
      })();

      onCleanup(() => {
        cancelled = true;
      });
    },
  );

  // Reset opened set when session changes.
  createEffect(
    () => sessionId(),
    () => {
      setOpened(new Set<string>());
      setFingerprint("");
    },
  );

  return null;
}
