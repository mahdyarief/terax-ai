import { errorMessage } from "@/core/errorMessage";
import { Button } from "@/ui/button";
import {
  createSignal,
  For,
  Loading,
  lazy,
  onSettled,
  Show,
  untrack,
} from "solid-js";
import StopRequests, { type StopRequest } from "./StopRequests";
import WorkerHandoff from "./WorkerHandoff";
import TeamSettings, { type Team } from "./TeamSettings";

const WorkerWorktrees = lazy(() => import("./WorkerWorktrees"));
type Member = {
  provider: "claude" | "codex";
  tabName: string;
  brief: string;
  role?: string;
  skills?: string[];
  taskSkills?: string[];
};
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
  | { kind: "stopRun"; runId: string; revision: number }
  | {
      kind: "sendMessage";
      runId: string;
      revision: number;
      requestId: string;
      message: string;
      artifact?: string;
    }
  | {
      kind: "resolveArtifact";
      runId: string;
      revision: number;
      artifact: string;
    }
  | { kind: "settings" }
  | { kind: "discoverSkills" }
  | { kind: "saveSettings"; team: Team }
  | { kind: "bindCoordinator"; pane: number | null }
  | { kind: "claimProposal"; id: string }
  | { kind: "decideStop"; id: string; allow: boolean }
  | { kind: "list" };
export type WorkerRequest = Request & {
  spaceId: string;
  activationEpoch: number;
  bootId: string;
};
export type Run = {
  runId: string;
  tabName: string;
  status: string;
  revision: number;
  canTakeover: boolean;
  tabId?: number;
  report?: string;
  provider?: string;
  complete?: boolean;
  canStop?: boolean;
  role?: string | null;
  canSend?: boolean;
  messages?: WorkerMessage[];
};
export type WorkerMessage = {
  sender: string;
  text: string;
  artifact?: string;
};
export type WorkerResult = {
  approvalId?: string;
  runs: Run[];
  briefs?: string[];
  team?: Team;
  discovered?: { id: string; text: string; source: string; revision: string }[];
  canManage?: boolean;
  roles?: Team["roles"][number][];
  skills?: string[];
  mcp?: boolean;
  coordinator?: number;
  stops?: StopRequest[];
  proposals?: { id: string; member: Member }[];
  member?: Member;
  path?: string;
};
type Props = {
  spaceId: string;
  name: string;
  activationEpoch: number;
  bootId: string;
  send: (request: WorkerRequest) => Promise<WorkerResult>;
  focus: (tabId: number) => void;
  close: () => void;
  activePane?: number;
  worktreeRoot?: string;
  onOpenWorktree?: (path: string) => void;
  onOpenFile?: (path: string) => void;
};

const MAX_WORKERS = 3;
const defaultMembers = (): Member[] => [
  { provider: "claude", tabName: "implement", brief: "" },
  { provider: "codex", tabName: "review", brief: "" },
];
function tabNamesValid(members: Member[]) {
  if (
    members.some(
      (m) =>
        m.tabName.trim() !== m.tabName ||
        new TextEncoder().encode(m.tabName).length > 64,
    )
  )
    return false;
  const names = members.map((m) => m.tabName.trim().toLowerCase());
  return names.every(Boolean) && new Set(names).size === names.length;
}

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
  const [showTrees, setShowTrees] = createSignal(false);
  const [draft, setDraft] = createSignal<Member[]>(defaultMembers());
  const [runs, setRuns] = createSignal<Run[]>([]);
  const [approval, setApproval] = createSignal<string>();
  const [confirmStop, setConfirmStop] = createSignal<{
    runId: string;
    tabName: string;
    provider?: string;
    revision: number;
  }>();
  const [busy, setBusy] = createSignal(false);
  const [team, setTeam] = createSignal<Team>();
  const [catalog, setCatalog] = createSignal<WorkerResult>();
  const [briefs, setBriefs] = createSignal<string[]>([]);
  const [error, setError] = createSignal("");
  let requestId = "";
  let generation = 0;
  // Solid may batch two clicks before the disabled state is committed.
  let pending = false;
  onSettled(() => {
    const initial = ++generation;
    void props.send({ ...scope, kind: "list" }).then(
      (result) => {
        if (initial === generation) {
          setRuns(result.runs);
          setCatalog(result);
        }
      },
      (e) => {
        if (initial === generation) setError(errorMessage(e));
      },
    );
    return () => {
      generation++;
    };
  });
  const frozen = () => busy() || !!approval();
  async function act(request: Request) {
    if (pending) return;
    pending = true;
    setConfirmStop(undefined);
    const current = ++generation;
    setBusy(true);
    setError("");
    try {
      const result = await props.send({ ...scope, ...request });
      if (current !== generation) return;
      setRuns(result.runs);
      if (request.kind === "list") setCatalog(result);
      if (request.kind === "settings") setTeam(result.team);
      if (request.kind === "reserve") {
        setApproval(result.approvalId);
        setBriefs(result.briefs ?? []);
      }
      if (request.kind === "claimProposal" && result.member) {
        requestId = "";
        setDraft([result.member]);
      }
      if (
        request.kind === "bindCoordinator" ||
        request.kind === "decideStop" ||
        request.kind === "claimProposal"
      ) {
        const listed = await props.send({ ...scope, kind: "list" });
        if (current !== generation) return;
        setRuns(listed.runs);
        setCatalog(listed);
      }
      if (request.kind === "approve" || request.kind === "cancel") {
        setApproval(undefined);
        requestId = "";
        if (request.kind === "approve")
          setDraft(
            draft().map((m) => ({ ...m, brief: "", taskSkills: undefined })),
          );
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
  function update(i: number, patch: Partial<Member>) {
    requestId = "";
    setDraft(draft().map((m, j) => (j === i ? { ...m, ...patch } : m)));
  }
  function addWorker() {
    const members = draft();
    if (members.length >= MAX_WORKERS) return;
    const taken = new Set(members.map((m) => m.tabName.trim().toLowerCase()));
    let n = members.length + 1;
    while (taken.has(`worker-${n}`)) n++;
    requestId = "";
    setDraft([
      ...members,
      { provider: "claude", tabName: `worker-${n}`, brief: "" },
    ]);
  }
  function removeWorker(i: number) {
    const members = draft();
    if (members.length <= 1) return;
    requestId = "";
    setDraft(members.filter((_, j) => j !== i));
  }
  function confirmStopRun() {
    const pendingStop = confirmStop();
    if (!pendingStop) return;
    setConfirmStop(undefined);
    const run = runs().find((r) => r.runId === pendingStop.runId);
    if (!run || !run.canStop || run.revision !== pendingStop.revision)
      return;
    void act({
      kind: "stopRun",
      runId: run.runId,
      revision: run.revision,
    });
  }
  return (
    <aside
      aria-label="Worker orchestration"
      class="flex h-full w-80 max-w-full flex-col gap-3 overflow-auto border-l border-koma-border bg-koma-panel p-3 text-xs text-koma-fg"
    >
      <Show when={team()}>
        {(config) => (
          <TeamSettings
            team={config()}
            discover={async () =>
              (await props.send({ ...scope, kind: "discoverSkills" }))
                .discovered ?? []
            }
            close={() => setTeam(undefined)}
            save={async (team) => {
              await props.send({ ...scope, kind: "saveSettings", team });
              requestId = "";
              setTeam(undefined);
              void act({ kind: "list" });
            }}
          />
        )}
      </Show>
      <Show when={!team()}>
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
        <Show
          when={
            props.worktreeRoot && props.onOpenWorktree && props.worktreeRoot
          }
          keyed
        >
          {(folder) => (
            <details onToggle={(e) => setShowTrees(e.currentTarget.open)}>
              <summary>Isolated Git worktrees</summary>
              <Show when={showTrees()}>
                <Loading>
                  <WorkerWorktrees
                    root={folder}
                    onOpen={(path) => props.onOpenWorktree?.(path)}
                  />
                </Loading>
              </Show>
            </details>
          )}
        </Show>
        <Show when={catalog()?.canManage}>
          <Button
            size="sm"
            variant="outline"
            disabled={frozen()}
            onClick={() => void act({ kind: "settings" })}
          >
            Roles, skills &amp; instructions
          </Button>
        </Show>
        <Show when={catalog()?.canManage && catalog()?.mcp}>
          <Show
            when={catalog()?.coordinator !== undefined}
            fallback={
              <Button
                size="sm"
                variant="outline"
                disabled={frozen() || props.activePane === undefined}
                onClick={() =>
                  props.activePane !== undefined &&
                  void act({ kind: "bindCoordinator", pane: props.activePane })
                }
              >
                Bind current terminal
              </Button>
            }
          >
            <Button
              size="sm"
              variant="outline"
              disabled={frozen()}
              onClick={() => void act({ kind: "bindCoordinator", pane: null })}
            >
              Unbind coordinator
            </Button>
          </Show>
        </Show>
        <StopRequests
          requests={catalog()?.stops ?? []}
          disabled={frozen()}
          decide={(id, allow) => void act({ kind: "decideStop", id, allow })}
        />
        <Show when={catalog()?.proposals?.length}>
          <div class="flex flex-col gap-1 border-t border-koma-border pt-2">
            <strong>Coordinator proposals</strong>
            <For each={catalog()?.proposals}>
              {(proposal) => (
                <div class="flex items-center gap-2">
                  <span class="flex-1 truncate">
                    {proposal.member.tabName} · {proposal.member.provider}
                  </span>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={frozen()}
                    aria-label={`Load proposal ${proposal.id}`}
                    onClick={() =>
                      void act({ kind: "claimProposal", id: proposal.id })
                    }
                  >
                    Load
                  </Button>
                </div>
              )}
            </For>
          </div>
        </Show>
        <p class="text-koma-dim">
          Coordinator stays in focus. 1–3 CLI workers open in background tabs.
          Keep secrets out of briefs.
        </p>
        <For each={draft()} keyed={false}>
          {(member, i) => (
            <div class="flex flex-col gap-2 border-t border-koma-border pt-2">
              <div class="flex flex-wrap items-end gap-2">
                <label class="flex min-w-0 flex-1 flex-col gap-1">
                  Worker {i + 1} tab name
                  <input
                    aria-label={`Worker ${i + 1} tab name`}
                    class="min-w-0 border border-koma-border bg-koma-bg p-2 text-xs"
                    value={member().tabName}
                    readonly={frozen()}
                    onInput={(e) =>
                      update(i, { tabName: e.currentTarget.value })
                    }
                  />
                </label>
                <label class="flex flex-col gap-1">
                  Provider
                  <select
                    aria-label={`Worker ${i + 1} provider`}
                    class="border border-koma-border bg-koma-bg p-2 text-xs"
                    value={member().provider}
                    disabled={frozen() || !!member().role}
                    onChange={(e) =>
                      update(i, {
                        provider: e.currentTarget.value as Member["provider"],
                      })
                    }
                  >
                    <option value="claude">claude</option>
                    <option value="codex">codex</option>
                  </select>
                </label>
                <Show when={draft().length > 1}>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={frozen()}
                    aria-label={`Remove worker ${i + 1}`}
                    onClick={() => removeWorker(i)}
                  >
                    Remove
                  </Button>
                </Show>
              </div>
              <Show when={catalog()?.roles?.length}>
                <label>
                  Role
                  <select
                    class="ml-2 bg-koma-bg p-1"
                    disabled={frozen()}
                    value={member().role ?? ""}
                    onChange={(e) => {
                      const role = catalog()?.roles?.find(
                        (r) => r.id === e.currentTarget.value,
                      );
                      update(i, {
                        role: role?.id,
                        provider: (role?.provider ??
                          member().provider) as Member["provider"],
                      });
                    }}
                  >
                    <option value="">Custom</option>
                    <For each={catalog()?.roles}>
                      {(r) => <option value={r.id}>{r.id}</option>}
                    </For>
                  </select>
                </label>
              </Show>
              <Show when={catalog()?.skills?.length}>
                <details>
                  <summary>Additional skills</summary>
                  <For each={catalog()?.skills}>
                    {(id) => (
                      <div class="grid grid-cols-2 gap-1">
                        <span class="col-span-2 truncate">{id}</span>
                        <For each={["skills", "taskSkills"] as const}>
                          {(field) => (
                            <label>
                              <input
                                type="checkbox"
                                disabled={frozen()}
                                checked={member()[field]?.includes(id) ?? false}
                                onChange={(e) => {
                                  const current = member()[field] ?? [];
                                  update(i, {
                                    [field]: e.currentTarget.checked
                                      ? [...current, id]
                                      : current.filter((x) => x !== id),
                                  });
                                }}
                              />{" "}
                              {field === "skills" ? "Worker" : "Task"}
                            </label>
                          )}
                        </For>
                      </div>
                    )}
                  </For>
                </details>
              </Show>
              <label class="flex flex-col gap-1">
                Brief · {member().tabName || "untitled"} · {member().provider}
                <textarea
                  aria-label={`Worker ${i + 1} brief`}
                  class="min-h-20 resize-y border border-koma-border bg-koma-bg p-2 text-xs"
                  value={member().brief}
                  readonly={frozen()}
                  onInput={(e) => update(i, { brief: e.currentTarget.value })}
                />
              </label>
            </div>
          )}
        </For>
        <Show when={draft().length < MAX_WORKERS}>
          <Button
            size="sm"
            variant="outline"
            disabled={frozen()}
            onClick={addWorker}
          >
            Add worker
          </Button>
        </Show>
        <Show when={!tabNamesValid(draft())}>
          <p class="text-koma-dim" aria-live="polite">
            Each worker needs a unique tab name.
          </p>
        </Show>
        <Show
          when={approval()}
          fallback={
            <Button
              size="sm"
              disabled={
                busy() ||
                !tabNamesValid(draft()) ||
                draft().some((m) => !m.brief.trim())
              }
              onClick={review}
            >
              Review tasks
            </Button>
          }
        >
          {(id) => (
            <div class="flex flex-wrap gap-2">
              <For each={briefs()}>
                {(brief, i) => (
                  <details class="w-full">
                    <summary>Instructions · {draft()[i()].tabName}</summary>
                    <pre class="whitespace-pre-wrap break-all">{brief}</pre>
                  </details>
                )}
              </For>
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
                Approve {draft().length} workers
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
            <div class="flex flex-col gap-1 border-t border-koma-border py-2">
              <div class="flex items-center gap-2">
                <button
                  type="button"
                  class="flex-1 text-left"
                  disabled={!run.tabId}
                  onClick={() => run.tabId && props.focus(run.tabId)}
                >
                  {run.tabName} · {run.status}
                  <Show when={run.role}>
                    {" · "}
                    {run.role}
                  </Show>
                  <Show when={run.provider}>
                    {" · "}
                    {run.provider}
                  </Show>
                  <Show when={run.complete && run.status !== "complete"}>
                    {" · complete"}
                  </Show>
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
                <Show when={run.canStop}>
                  <Button
                    size="sm"
                    disabled={busy()}
                    variant="outline"
                    aria-label={`Stop ${run.tabName}`}
                    onClick={() =>
                      setConfirmStop({
                        runId: run.runId,
                        tabName: run.tabName,
                        provider: run.provider,
                        revision: run.revision,
                      })
                    }
                  >
                    Stop
                  </Button>
                </Show>
              </div>
              <Show
                keyed
                when={
                  confirmStop()?.runId === run.runId
                    ? confirmStop()
                    : undefined
                }
              >
                {(pendingStop) => (
                  <div
                    role="group"
                    aria-label={`Confirm stop ${pendingStop.tabName}`}
                    class="flex flex-col gap-1 border-l-2 border-destructive pl-2 text-xs"
                  >
                    <p>
                      Stop {pendingStop.tabName} ·{" "}
                      {pendingStop.provider ?? "unknown provider"}? Stops the
                      worker process and may lose unsaved work.
                    </p>
                    <div class="flex gap-2">
                      <Button
                        size="sm"
                        variant="destructive"
                        disabled={busy()}
                        onClick={confirmStopRun}
                      >
                        Confirm stop
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy()}
                        onClick={() => setConfirmStop(undefined)}
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                )}
              </Show>
              <Show when={run.report}>
                <p class="select-text whitespace-pre-wrap break-all text-koma-dim">
                  {run.report}
                </p>
              </Show>
              <WorkerHandoff
                scope={scope}
                run={run}
                disabled={busy()}
                send={props.send}
                onSnapshot={setRuns}
                onOpen={props.onOpenFile}
              />
            </div>
          )}
        </For>
      </Show>
    </aside>
  );
}
