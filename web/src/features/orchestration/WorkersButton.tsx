import { useTopic } from "@/core/state";
import { createEffect, createSignal, onCleanup, Show, untrack } from "solid-js";
import type { WorkerRequest } from "./WorkerPanel";

type Scope = Pick<WorkerRequest, "spaceId" | "activationEpoch" | "bootId">;
type Props = Scope & {
  /** Changes with the Space, its activation and the Terax run. */
  key: string;
  open: boolean;
  toggle: () => void;
  send: (
    request: Scope & { kind: "waiting" },
  ) => Promise<{ waiting?: number }>;
};

export default function WorkersButton(props: Props) {
  return (
    <button
      type="button"
      class="h-6 border border-koma-border px-2 text-xs text-koma-fg hover:bg-koma-hover"
      aria-expanded={props.open ? "true" : "false"}
      onClick={() => props.toggle()}
    >
      Workers
      <Show keyed when={props.key}>
        {(_key: string) => <Waiting {...props} />}
      </Show>
    </button>
  );
}

/**
 * The topic counts every open decision of the Space. Only when there is one
 * does this ask how many of them this window or device may take.
 */
function Waiting(props: Props) {
  const { send, ...scope } = untrack(() => ({
    send: props.send,
    spaceId: props.spaceId,
    activationEpoch: props.activationEpoch,
    bootId: props.bootId,
  }));
  const [count, setCount] = createSignal(0);
  const topic = useTopic(`workers:${scope.spaceId}`) as {
    value?: { activationEpoch: number; revision: number; waiting?: number };
  };
  const signal = () => {
    const value = topic.value;
    return value?.waiting && value.activationEpoch === scope.activationEpoch
      ? value.revision
      : undefined;
  };
  let latest = 0;
  onCleanup(() => {
    latest = -1;
  });
  createEffect(signal, (revision) => {
    const request = ++latest;
    if (revision === undefined) {
      setCount(0);
      return;
    }
    const show = (waiting = 0) => {
      if (request === latest) setCount(waiting);
    };
    // shortcut: a failed request hides the count until the next change; retry
    // here if a lost reply turns out to hide decisions.
    send({ ...scope, kind: "waiting" }).then(
      (result) => show(result.waiting),
      () => show(),
    );
  });
  return (
    <Show when={count()}>
      <span
        aria-hidden="true"
        class="ml-1 bg-koma-fg px-1 text-koma-bg tabular-nums"
      >
        {count()}
      </span>
      <span class="sr-only">
        , {count()} waiting {count() === 1 ? "decision" : "decisions"}
      </span>
    </Show>
  );
}
