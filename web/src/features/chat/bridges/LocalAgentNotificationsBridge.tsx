import { osNotify } from "@/features/agents/lib/notify";
import type { Accessor } from "solid-js";
import { createEffect, createSignal } from "solid-js";
import type { AgentRunStatus } from "./AgentRunBridge";

export type LocalAgentNotificationKind = "attention" | "finished" | "error";

export interface LocalAgentNotificationsBridgeProps {
  status?: AgentRunStatus | Accessor<AgentRunStatus>;
  error?: string | null | Accessor<string | null>;
  visible?: boolean | Accessor<boolean>;
  focused?: boolean | Accessor<boolean>;
  onActivate?: () => void;
  setLocalAgent?: (status: "working" | "waiting" | null) => void;
  notify?: (
    kind: LocalAgentNotificationKind,
    title: string,
    body?: string,
  ) => void | Promise<void>;
}

function read<T>(value: T | Accessor<T> | undefined): T | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "function") return (value as Accessor<T>)();
  return value;
}

function isBusy(status: AgentRunStatus): boolean {
  return (
    status === "thinking" ||
    status === "streaming" ||
    status === "awaiting-approval"
  );
}

function liveStatus(status: AgentRunStatus): "working" | "waiting" | null {
  if (status === "awaiting-approval") return "waiting";
  if (status === "thinking" || status === "streaming") return "working";
  return null;
}

export function LocalAgentNotificationsBridge(
  props: LocalAgentNotificationsBridgeProps = {},
) {
  const [prev, setPrev] = createSignal<AgentRunStatus>(
    (read(props.status) as AgentRunStatus | undefined) ?? "idle",
  );

  createEffect(
    () => [
      read(props.status),
      read(props.error),
      read(props.visible),
      read(props.focused),
    ] as const,
    () => {
      const status =
        (read(props.status) as AgentRunStatus | undefined) ?? "idle";
      const error = read(props.error) ?? null;
      const visible = read(props.visible) ?? false;
      const focused = read(props.focused) ?? true;

      props.setLocalAgent?.(liveStatus(status));

      const was = prev();
      if (was === status) return;
      setPrev(status);

      const fire = async (
        kind: LocalAgentNotificationKind,
        title: string,
        body?: string,
      ) => {
        if (props.notify) {
          await props.notify(kind, title, body);
          return;
        }
        if (focused && visible) return;
        await osNotify(title, body ?? "");
      };

      if (status === "awaiting-approval") {
        void fire(
          "attention",
          "Terax needs your approval",
          "Approve a tool to continue",
        );
      } else if (status === "error") {
        void fire("error", "Terax run failed", error ?? undefined);
      } else if (status === "idle" && isBusy(was)) {
        void fire("finished", "Terax finished", "Your task is ready");
      }

      if (status === "awaiting-approval") {
        props.onActivate?.();
      }
    },
  );

  return null;
}
