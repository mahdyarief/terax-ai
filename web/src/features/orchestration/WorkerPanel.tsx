import { errorMessage } from "@/core/errorMessage";
import { Button } from "@/ui/button";
import { createSignal, For, onSettled, Show, untrack } from "solid-js";

type Member = { provider: "claude" | "codex"; tabName: string; brief: string };
type Request =
  | { kind: "reserve"; requestId: string; members: Member[] }
  | {
      kind: "approve";
      members: Member[];
      requestId: string;
      approvalId: string;
    }
  | { kind: "cancel"; requestId: string; approvalId: string }
  | { kind: "takeover"; runId: string; revision: number }
  | { kind: "list" };
export type WorkerRequest = Request & {
  spaceId: string;
  activationEpoch: number;
  bootId: string;
};
type Run = {
  runId: string;
  tabName: string;
  status: string;
  revision: number;
  canTakeover: boolean;
  tabId?: number;
};
export type WorkerResult = { approvalId?: string; runs: Run[] };
type Props = {
  spaceId: string;
  name: string;
  activationEpoch: number;
  bootId: string;
  send: (request: WorkerRequest) => Promise<WorkerResult>;
  focus: (tabId: number) => void;
  close: () => void;
};

export default function WorkerPanel(props: Props) {
  // A different workspace or activation invalidates the entire approval, including late replies.
  return (
    <Show
      keyed
      when={JSON.stringify([
        props.bootId,
        props.spaceId,
        props.activationEpoch,
      ])}
    >
      {(_key: string) => <Session {...props} />}
    </Show>
  );
}

function Session(props: Props) {
  const scope = untrack(() => ({
    spaceId: props.spaceId,
    activationEpoch: props.activationEpoch,
    bootId: props.bootId,
  }));
  const [draft, setDraft] = createSignal<Member[]>([
    { provider: "claude", tabName: "implement", brief: "" },
    { provider: "codex", tabName: "review", brief: "" },
  ]);
  const [runs, setRuns] = createSignal<Run[]>([]);
  const [approval, setApproval] = createSignal<string>();
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal("");
  let requestId = "";
  let generation = 0;
  // Solid may batch two clicks before the disabled state is committed.
  let pending = false;
  onSettled(() => {
    const initial = ++generation;
    void props.send({ ...scope, kind: "list" }).then(
      (result) => {
        if (initial === generation) setRuns(result.runs);
      },
      (e) => {
        if (initial === generation) setError(errorMessage(e));
      },
    );
    return () => {
      generation++;
    };
  });
  async function act(request: Request) {
    if (pending) return;
    pending = true;
    const current = ++generation;
    setBusy(true);
    setError("");
    try {
      const result = await props.send({ ...scope, ...request });
      if (current !== generation) return;
      setRuns(result.runs);
      if (request.kind === "reserve") setApproval(result.approvalId);
      if (request.kind === "approve" || request.kind === "cancel") {
        setApproval(undefined);
        requestId = "";
        if (request.kind === "approve")
          setDraft(draft().map((m) => ({ ...m, brief: "" })));
      }
    } catch (e) {
      if (current !== generation) return;
      setError(errorMessage(e));
      if (request.kind === "approve") {
        // A partial launch may have escaped; read current runs once, never retry the launch.
        void props.send({ ...scope, kind: "list" }).then(
          (result) => {
            if (current === generation) setRuns(result.runs);
          },
          () => {},
        );
      }
    } finally {
      pending = false;
      setBusy(false);
    }
  }
  function review() {
    // getRandomValues also works on HTTP LAN clients without randomUUID.
    requestId ||= Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
      n.toString(16).padStart(2, "0"),
    ).join("");
    void act({ kind: "reserve", requestId, members: draft() });
  }
  return (
    <aside
      aria-label="Worker orchestration"
      class="flex h-full w-80 max-w-full flex-col gap-3 overflow-auto border-l border-koma-border bg-koma-panel p-3 text-xs text-koma-fg"
    >
      <header class="flex items-center gap-2">
        <strong class="flex-1 truncate">Workers · {props.name}</strong>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy()}
          onClick={() => void act({ kind: "list" })}
        >
          Refresh
        </Button>
        <Button size="sm" variant="ghost" onClick={props.close}>
          Close
        </Button>
      </header>
      <p class="text-koma-dim">
        Coordinator stays in focus. Both CLI workers open in background tabs.
        Keep secrets out of briefs.
      </p>
      <For each={[0, 1]}>
        {(i) => (
          <label class="flex flex-col gap-1">
            {draft()[i].tabName} · {draft()[i].provider}
            <textarea
              class="min-h-20 resize-y border border-koma-border bg-koma-bg p-2 text-xs"
              value={draft()[i].brief}
              readonly={busy() || !!approval()}
              onInput={(e) => {
                const brief = e.currentTarget.value;
                requestId = "";
                setDraft(
                  draft().map((m, j) => (j === i ? { ...m, brief } : m)),
                );
              }}
            />
          </label>
        )}
      </For>
      <Show
        when={approval()}
        fallback={
          <Button
            size="sm"
            disabled={busy() || draft().some((m) => !m.brief.trim())}
            onClick={review}
          >
            Review tasks
          </Button>
        }
      >
        {(id) => (
          <div class="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={busy()}
              onClick={() =>
                void act({
                  kind: "approve",
                  members: draft(),
                  requestId,
                  approvalId: id(),
                })
              }
            >
              Approve 2 workers
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy()}
              onClick={() =>
                void act({ kind: "cancel", requestId, approvalId: id() })
              }
            >
              Cancel
            </Button>
            <Show when={error()}>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy()}
                onClick={() => {
                  // Drop the stale approval locally so edits need a fresh review, with no request sent.
                  setApproval(undefined);
                  requestId = "";
                }}
              >
                Edit draft
              </Button>
            </Show>
          </div>
        )}
      </Show>
      <Show when={error()}>
        <p role="alert" class="select-text text-destructive">
          {error()}
        </p>
      </Show>
      <For each={runs()}>
        {(run) => (
          <div class="flex items-center gap-2 border-t border-koma-border py-2">
            <button
              type="button"
              class="flex-1 text-left"
              disabled={!run.tabId}
              onClick={() => run.tabId && props.focus(run.tabId)}
            >
              {run.tabName} · {run.status}
            </button>
            <Show when={run.canTakeover}>
              <Button
                size="sm"
                disabled={busy()}
                variant="outline"
                onClick={() =>
                  void act({
                    kind: "takeover",
                    runId: run.runId,
                    revision: run.revision,
                  })
                }
              >
                Take over
              </Button>
            </Show>
          </div>
        )}
      </For>
    </aside>
  );
}
