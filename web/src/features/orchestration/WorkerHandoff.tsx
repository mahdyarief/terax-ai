import { errorMessage } from "@/core/errorMessage";
import { Button } from "@/ui/button";
import { createSignal, For, onCleanup, Show } from "solid-js";
import { errorText } from "./approveGroup";
import type { Run, WorkerRequest, WorkerResult } from "./WorkerPanel";

type Scope = {
  spaceId: string;
  activationEpoch: number;
  bootId: string;
};

type Props = {
  scope: Scope;
  run: Run;
  disabled: boolean;
  send: (request: WorkerRequest) => Promise<WorkerResult>;
  onSnapshot: (runs: Run[]) => void;
  onOpen?: (path: string) => void;
};

function nextRequestId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}

const NOT_OPENED = new Set([
  "not_found",
  "permission_denied",
  "permission denied",
]);

/** Opens a reported file by the path the host gives back for it. */
export function OpenFileButton(props: {
  scope: Scope;
  runId: string;
  revision: number;
  path: string;
  label?: string;
  ariaLabel?: string;
  disabled: boolean;
  send: Props["send"];
  onOpen?: (path: string) => void;
}) {
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  let pending = false;
  let alive = true;
  onCleanup(() => {
    alive = false;
  });
  async function open() {
    if (pending || props.disabled) return;
    pending = true;
    setBusy(true);
    setError("");
    try {
      const { path } = await props.send({
        ...props.scope,
        kind: "resolveArtifact",
        runId: props.runId,
        revision: props.revision,
        artifact: props.path,
      });
      if (!alive) return;
      if (!path) throw new Error("not_found");
      props.onOpen?.(path);
    } catch (e) {
      if (alive)
        setError(
          NOT_OPENED.has(errorMessage(e))
            ? "This file cannot be opened. It was moved or deleted, or it is not in this Space."
            : errorText(e),
        );
    } finally {
      pending = false;
      if (alive) setBusy(false);
    }
  }
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        disabled={busy() || props.disabled || !props.onOpen}
        aria-label={props.ariaLabel}
        onClick={() => void open()}
      >
        {props.label ?? "Open file"}
      </Button>
      <Show when={error()}>
        <p role="alert" class="select-text break-words text-destructive">
          {error()}
        </p>
      </Show>
    </>
  );
}

export default function WorkerHandoff(props: Props) {
  const [message, setMessage] = createSignal("");
  const [artifact, setArtifact] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  let pending = false;
  let requestId = "";
  let key = "";
  let seq = 0;
  let alive = true;
  onCleanup(() => {
    alive = false;
  });

  const sendKey = () => `${message()}\u0000${artifact()}`;

  async function send() {
    if (pending || props.disabled) return;
    const text = message().trim();
    if (!text) return;
    const attachment = artifact().trim();
    if (sendKey() !== key) {
      key = sendKey();
      requestId = nextRequestId();
    }
    pending = true;
    const current = ++seq;
    setBusy(true);
    setError("");
    try {
      const result = await props.send({
        ...props.scope,
        kind: "sendMessage",
        runId: props.run.runId,
        revision: props.run.revision,
        requestId,
        message: text,
        ...(attachment ? { artifact: attachment } : {}),
      });
      if (!alive || current !== seq) return;
      props.onSnapshot(result.runs ?? []);
      setMessage("");
      setArtifact("");
      key = "";
      requestId = "";
    } catch (e) {
      if (!alive || current !== seq) return;
      setError(errorText(e));
    } finally {
      pending = false;
      if (alive) setBusy(false);
    }
  }

  const openButton = (path: () => string) => (
    <OpenFileButton
      {...props}
      runId={props.run.runId}
      revision={props.run.revision}
      path={path()}
      label={`Open ${path()}`}
      ariaLabel={`Open artifact ${path()} for ${props.run.tabName}`}
      disabled={busy() || props.disabled}
    />
  );

  return (
    <div class="flex flex-col gap-1">
      <Show when={props.run.artifact}>{(path) => openButton(path)}</Show>
      <Show when={props.run.messages?.length}>
        <div
          role="group"
          aria-label={`Inbox for ${props.run.tabName}`}
          class="flex flex-col gap-1 border-l-2 border-koma-border pl-2"
        >
          <For each={props.run.messages}>
            {(entry) => (
              <div class="flex flex-col gap-1">
                <p class="select-text whitespace-pre-wrap break-all">
                  <span class="text-koma-dim">{entry.sender}: </span>
                  {entry.text}
                </p>
                <Show when={entry.artifact}>{(path) => openButton(path)}</Show>
              </div>
            )}
          </For>
        </div>
      </Show>
      <Show when={props.run.canSend}>
        <form
          aria-label={`Send message to ${props.run.tabName}`}
          class="flex flex-col gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <label class="flex flex-col gap-1">
            Message to {props.run.tabName}
            <textarea
              aria-label={`Message to ${props.run.tabName}`}
              class="min-h-16 resize-y border border-koma-border bg-koma-bg p-2 text-xs"
              value={message()}
              disabled={busy() || props.disabled}
              onInput={(e) => setMessage(e.currentTarget.value)}
            />
          </label>
          <label class="flex flex-col gap-1">
            Artifact path (optional)
            <input
              aria-label={`Artifact for ${props.run.tabName}`}
              class="min-w-0 border border-koma-border bg-koma-bg p-2 text-xs"
              value={artifact()}
              disabled={busy() || props.disabled}
              onInput={(e) => setArtifact(e.currentTarget.value)}
            />
          </label>
          <Button
            size="sm"
            type="submit"
            disabled={busy() || props.disabled || !message().trim()}
          >
            Send
          </Button>
        </form>
      </Show>
      <Show when={error()}>
        <p role="alert" class="select-text text-destructive">
          {error()}
        </p>
      </Show>
    </div>
  );
}
