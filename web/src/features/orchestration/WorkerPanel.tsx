import { errorMessage } from "@/core/errorMessage";
import { useTopic } from "@/core/state";
import { Button } from "@/ui/button";
import {
  createEffect,
  createSignal,
  For,
  Loading,
  lazy,
  onSettled,
  Show,
  untrack,
} from "solid-js";
import { CopyButton } from "@/ui/copy-button";
import AgentSelect, { agentName } from "./AgentSelect";
import StopRequests, { type StopRequest } from "./StopRequests";
import WorkerHandoff from "./WorkerHandoff";
import TeamSettings, { MODEL_PATTERN, type Team } from "./TeamSettings";

const WorkerWorktrees = lazy(() => import("./WorkerWorktrees"));
type Member = {
  provider: string;
  // Host to panel only: the resolved command, never sent back.
  command?: string;
  // Host to panel only: whether a follow-up continues the old conversation,
  // and the name of the worker that had it.
  conversation?: "continues" | "new";
  previous?: string | null;
  // The run this task follows up, kept for the host.
  origin?: string;
  model?: string;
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
  | { kind: "returnRun"; runId: string; revision: number }
  | { kind: "stopRun"; runId: string; revision: number }
  | { kind: "dismissBrief"; runId: string; revision: number }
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
  | { kind: "claimProposals"; ids: string[] }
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
  brief?: string;
  revision: number;
  canTakeover: boolean;
  canReturn?: boolean;
  tabId?: number;
  report?: string;
  artifact?: string;
  provider?: string;
  model?: string;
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
  coordinatorName?: string;
  stops?: StopRequest[];
  proposals?: { id: string; member: Member }[];
  members?: Member[];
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
const workers = (n: number) => `${n} ${n === 1 ? "worker" : "workers"}`;
const withoutShown = ({
  command: _command,
  conversation: _conversation,
  previous: _previous,
  ...member
}: Member): Member => member;
const modelsValid = (members: Member[]) =>
  members.every((m) => m.model === undefined || MODEL_PATTERN.test(m.model));
// getRandomValues also works on HTTP LAN clients without randomUUID.
const newRequestId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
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

const draftKey = (p: Pick<Props, "bootId" | "spaceId" | "activationEpoch">) =>
  JSON.stringify([p.bootId, p.spaceId, p.activationEpoch]);
/** Unfinished drafts of this window. Never an approval: the review runs again. */
const drafts = new Map<string, Member[]>();
/** Requests that still change a draft after their panel has closed. */
const flights = new Map<string, Promise<void>>();

export default function WorkerPanel(props: Props) {
  // A different workspace or activation invalidates the entire approval, including late replies.
  return (
    <Show
      keyed
      when={draftKey(props)}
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
  const key = draftKey(scope);
  const kept = drafts.get(key);
  // Also used to withdraw a review while the panel closes.
  const send = untrack(() => props.send);
  const [showTrees, setShowTrees] = createSignal(false);
  const [draft, setDraft] = createSignal<Member[]>(kept ?? defaultMembers());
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
  const [reviewed, setReviewed] = createSignal<Member[]>([]);
  const [error, setError] = createSignal("");
  // The draft holds input that exists nowhere else, so dropping it needs a yes.
  const [touched, setTouched] = createSignal(!!kept);
  const [confirmDiscard, setConfirmDiscard] = createSignal(false);
  const [confirmClaim, setConfirmClaim] = createSignal<string[]>();
  const [manual, setManual] = createSignal<boolean | undefined>(
    kept ? true : undefined,
  );
  const bound = () => catalog()?.coordinator !== undefined;
  const manualOpen = () => manual() ?? !bound();
  const proposals = () => catalog()?.proposals ?? [];
  let requestId = "";
  let generation = 0;
  // Solid may batch two clicks before the disabled state is committed.
  let pending: Request["kind"] | undefined;
  let alive = true;
  let listing = false;
  let listNeeded = false;
  /** Shown while the host could not be reached for the list. */
  let unreached: string | undefined;
  /** Reads the list when nothing else is in flight; later calls join into one. */
  async function relist() {
    if (!alive || pending || listing || !listNeeded) return;
    listNeeded = false;
    listing = true;
    const current = generation;
    const seen = listed;
    try {
      const result = await props.send({ ...scope, kind: "list" });
      if (unreached && untrack(error) === unreached) setError("");
      unreached = undefined;
      if (current === generation) showList(result);
      // An action overtook this reply, and it did not list by itself.
      else if (seen === listed) listNeeded = true;
    } catch (e) {
      // An error during a review would offer to drop the approval.
      if (current === generation && !approval()) setError(errorMessage(e));
      // No answer, unlike a refusal ({ code }): the change that asked for this
      // list is not announced again, so ask again.
      if (e instanceof Error) {
        unreached = errorMessage(e);
        setTimeout(() => {
          listNeeded = true;
          void relist();
        }, 2000);
      }
    } finally {
      listing = false;
      void relist();
    }
  }
  let listed = 0;
  function showList(result: WorkerResult) {
    listed++;
    setRuns(result.runs);
    setCatalog(result);
    // Drop questions about something that has changed or gone meanwhile.
    setConfirmStop((stop) =>
      result.runs.some(
        (r) => r.runId === stop?.runId && r.revision === stop.revision,
      )
        ? stop
        : undefined,
    );
    setConfirmClaim((ids) =>
      ids?.every((id) => result.proposals?.some((p) => p.id === id))
        ? ids
        : undefined,
    );
  }
  const topic = useTopic(`workers:${scope.spaceId}`) as {
    value?: { activationEpoch: number; revision: number };
  };
  const revision = () =>
    topic.value?.activationEpoch === scope.activationEpoch
      ? topic.value.revision
      : undefined;
  // The first list covers a revision that is already known here.
  let seenRevision = untrack(revision);
  createEffect(revision, (next) => {
    if (next === undefined || next === seenRevision) return;
    seenRevision = next;
    listNeeded = true;
    void relist();
  });
  onSettled(() => {
    listNeeded = true;
    const flight = flights.get(key);
    if (flight) {
      // A panel that closed during a claim or approve still owns the draft.
      pending = "claimProposals";
      setBusy(true);
      void flight.then(() => {
        if (!alive) return;
        const late = drafts.get(key);
        setDraft(late ?? defaultMembers());
        setTouched(!!late);
        setManual(late ? true : undefined);
        pending = undefined;
        setBusy(false);
        void relist();
      });
    }
    void relist();
    return () => {
      alive = false;
      generation++;
      if (pending !== "approve" && pending !== "cancel")
        void withdraw(requestId, untrack(approval));
    };
  });
  /** Frees the reserved slots; if this fails the review simply expires. */
  async function withdraw(requestId: string, approvalId?: string) {
    if (!approvalId) return;
    try {
      await send({ ...scope, kind: "cancel", requestId, approvalId });
    } catch {}
  }
  function edit(members: Member[]) {
    requestId = "";
    setTouched(true);
    setDraft(members);
    drafts.set(key, members);
  }
  function discard() {
    requestId = "";
    drafts.delete(key);
    setConfirmDiscard(false);
    setTouched(false);
    setDraft(defaultMembers());
  }
  const frozen = () => busy() || !!approval();
  async function act(request: Request) {
    if (pending) return;
    const done = perform(request);
    if (request.kind !== "claimProposals" && request.kind !== "approve")
      return done;
    flights.set(key, done);
    await done;
    if (flights.get(key) === done) flights.delete(key);
  }
  async function perform(request: Request) {
    pending = request.kind;
    setConfirmStop(undefined);
    setConfirmDiscard(false);
    setConfirmClaim(undefined);
    const current = ++generation;
    setBusy(true);
    setError("");
    if (request.kind === "list") {
      // Sent now, so it covers every earlier change and any overtaken list.
      listNeeded = false;
      listed++;
    }
    try {
      const result = await props.send({ ...scope, ...request });
      // The host no longer lists claimed proposals, so the draft is their only
      // copy: keep it before anything else, also when the panel has closed.
      const claimed =
        request.kind === "claimProposals"
          ? result.members?.map(withoutShown)
          : undefined;
      if (claimed?.length) drafts.set(key, claimed);
      if (request.kind === "approve") drafts.delete(key);
      if (current !== generation) {
        if (request.kind === "reserve")
          void withdraw(request.requestId, result.approvalId);
        return;
      }
      if (request.kind === "list") showList(result);
      else setRuns(result.runs);
      if (request.kind === "settings") setTeam(result.team);
      if (request.kind === "reserve") {
        setReviewed(result.members ?? []);
        setApproval(result.approvalId);
        setBriefs(result.briefs ?? []);
      }
      if (request.kind === "claimProposals") {
        if (!claimed?.length) throw new Error("No proposals returned");
        edit(claimed);
        requestId = newRequestId();
        setCatalog((c) =>
          c && {
            ...c,
            proposals: c.proposals?.filter((p) => !request.ids.includes(p.id)),
          },
        );
        try {
          const reserved = await props.send({
            ...scope,
            kind: "reserve",
            requestId,
            members: claimed,
          });
          if (current !== generation) {
            void withdraw(requestId, reserved.approvalId);
            return;
          }
          setRuns(reserved.runs);
          setReviewed(reserved.members ?? result.members ?? []);
          setApproval(reserved.approvalId);
          setBriefs(reserved.briefs ?? []);
        } catch (e) {
          if (current === generation) setManual(true);
          throw e;
        }
      }
      if (
        request.kind === "bindCoordinator" ||
        request.kind === "decideStop"
      )
        listNeeded = true;
      if (request.kind === "approve" || request.kind === "cancel") {
        setApproval(undefined);
        requestId = "";
        if (request.kind === "approve") {
          setTouched(false);
          setDraft(
            draft().map((m) => ({
              ...m,
              brief: "",
              taskSkills: undefined,
              origin: undefined,
            })),
          );
        } else setManual(true);
      }
    } catch (e) {
      if (current !== generation) return;
      setError(errorMessage(e));
      // A partial launch may have escaped; read current runs once, never retry the launch.
      if (request.kind === "approve") listNeeded = true;
    } finally {
      pending = undefined;
      setBusy(false);
      void relist();
    }
  }
  function review() {
    requestId ||= newRequestId();
    void act({ kind: "reserve", requestId, members: draft() });
  }
  function claim(ids: string[]) {
    if (touched()) setConfirmClaim(ids);
    else void act({ kind: "claimProposals", ids });
  }
  function update(i: number, patch: Partial<Member>) {
    edit(draft().map((m, j) => (j === i ? { ...m, ...patch } : m)));
  }
  function addWorker() {
    const members = draft();
    if (members.length >= MAX_WORKERS) return;
    const taken = new Set(members.map((m) => m.tabName.trim().toLowerCase()));
    let n = members.length + 1;
    while (taken.has(`worker-${n}`)) n++;
    edit([
      ...members,
      { provider: "claude", tabName: `worker-${n}`, brief: "" },
    ]);
  }
  function removeWorker(i: number) {
    const members = draft();
    if (members.length <= 1) return;
    edit(members.filter((_, j) => j !== i));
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
        <Show when={catalog()?.coordinatorName}>
          {(name) => <p class="truncate">Coordinator · {name()}</p>}
        </Show>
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
            Models, roles, skills &amp; instructions
          </Button>
        </Show>
        <Show when={catalog()?.canManage && catalog()?.mcp}>
          <Show
            when={bound()}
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
        <Show when={catalog()?.canManage && !bound()}>
          <p class="text-koma-dim">
            {catalog()?.mcp
              ? "Bind a terminal, then ask it for workers in plain words."
              : "Enable MCP in settings, bind a terminal, then ask it for workers."}
          </p>
        </Show>
        <Show when={bound() && !proposals().length && !approval()}>
          <p class="text-koma-dim">
            Ask the coordinator: “Start two Opus workers, one for the backend
            and one for tests.”
          </p>
        </Show>
        <Show when={proposals().length}>
          <div class="flex flex-col gap-1 border-t border-koma-border pt-2">
            <strong>Coordinator proposals</strong>
            <For each={proposals()} keyed={(p) => p.id}>
              {(proposal) => (
                <div class="flex items-center gap-2">
                  <span class="min-w-0 flex-1 truncate">
                    {proposal().member.tabName} · {agentName(proposal().member.provider)}
                    {proposal().member.model && ` · ${proposal().member.model}`}
                  </span>
                  <Show when={proposals().length > 1}>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={frozen()}
                      aria-label={`Review only ${proposal().member.tabName}`}
                      onClick={() => claim([proposal().id])}
                    >
                      Review
                    </Button>
                  </Show>
                </div>
              )}
            </For>
            <Button
              size="sm"
              disabled={frozen()}
              onClick={() =>
                claim(
                  proposals()
                    .slice(0, MAX_WORKERS)
                    .map((p) => p.id),
                )
              }
            >
              Review {workers(Math.min(proposals().length, MAX_WORKERS))}
            </Button>
            <Show when={confirmClaim()}>
              {(ids) => (
                <div
                  role="group"
                  aria-label="Confirm replace draft"
                  class="flex flex-col gap-1 border-l-2 border-destructive pl-2 text-xs"
                >
                  <p>Replace your unsent worker draft with these proposals?</p>
                  <div class="flex gap-2">
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={frozen()}
                      onClick={() =>
                        void act({ kind: "claimProposals", ids: ids() })
                      }
                    >
                      Replace draft
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setConfirmClaim(undefined)}
                    >
                      Keep draft
                    </Button>
                  </div>
                </div>
              )}
            </Show>
          </div>
        </Show>
        <details open={manualOpen()}>
          <summary
            onClick={(e) => {
              // Controlled, so binding a coordinator can still fold the default.
              e.preventDefault();
              setManual(!manualOpen());
            }}
          >
            Add workers manually
          </summary>
          <div class="flex flex-col gap-3 pt-2">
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
                      Agent
                      <AgentSelect
                        label={`Worker ${i + 1} agent`}
                        value={member().provider}
                        disabled={frozen() || !!member().role}
                        onChange={(provider) => update(i, { provider })}
                      />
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
                  <label class="flex flex-col gap-1">
                    Model (optional)
                    <input
                      aria-label={`Worker ${i + 1} model`}
                      class="min-w-0 border border-koma-border bg-koma-bg p-2 text-xs"
                      placeholder="CLI default"
                      value={member().model ?? ""}
                      readonly={frozen()}
                      onInput={(e) =>
                        update(i, { model: e.currentTarget.value || undefined })
                      }
                    />
                  </label>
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
                            provider: role?.provider ?? member().provider,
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
                    Brief · {member().tabName || "untitled"} · {agentName(member().provider)}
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
            <Show when={touched() && !approval()}>
              <Show
                when={confirmDiscard()}
                fallback={
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={frozen()}
                    onClick={() => setConfirmDiscard(true)}
                  >
                    Discard draft
                  </Button>
                }
              >
                <div
                  role="group"
                  aria-label="Confirm discard draft"
                  class="flex flex-col gap-1 border-l-2 border-destructive pl-2 text-xs"
                >
                  <p>Discard this unsent worker draft?</p>
                  <div class="flex gap-2">
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={frozen()}
                      onClick={discard}
                    >
                      Confirm discard
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => setConfirmDiscard(false)}
                    >
                      Continue editing
                    </Button>
                  </div>
                </div>
              </Show>
            </Show>
            <Show when={!tabNamesValid(draft())}>
              <p class="text-koma-dim" aria-live="polite">
                Each worker needs a unique tab name.
              </p>
            </Show>
            <Show when={!modelsValid(draft())}>
              <p class="text-koma-dim" aria-live="polite">
                A model name has up to 64 letters, digits or . _ : / [ ] - and
                does not start with a dash.
              </p>
            </Show>
            <Show when={!approval()}>
              <Button
                size="sm"
                disabled={
                  busy() ||
                  !tabNamesValid(draft()) ||
                  !modelsValid(draft()) ||
                  draft().some((m) => !m.brief.trim())
                }
                onClick={review}
              >
                Review tasks
              </Button>
            </Show>
          </div>
        </details>
        <Show when={approval()}>
          {(id) => (
            <div class="flex flex-wrap gap-2">
              <For each={draft()}>
                {(member, i) => (
                  <section
                    aria-label={`Review ${member.tabName}`}
                    class="flex w-full flex-col gap-1 border-t border-koma-border pt-2"
                  >
                    <strong class="break-all">
                      {member.tabName} · {agentName(member.provider)} ·{" "}
                      {member.model ?? "CLI default model"}
                      {member.role && ` · ${member.role}`}
                    </strong>
                    <Show when={reviewed()[i()]?.command}>
                      <code class="break-all text-koma-dim">
                        {reviewed()[i()]?.command}
                      </code>
                    </Show>
                    <Show when={reviewed()[i()]?.conversation}>
                      {(conversation) => (
                        <p>
                          {conversation() === "continues"
                            ? `Continues the old conversation of ${reviewed()[i()]?.previous}. If ${reviewed()[i()]?.previous} is still running, approving ends it first.`
                            : "Starts a new conversation. The worker does not remember the earlier task."}
                        </p>
                      )}
                    </Show>
                    <pre class="whitespace-pre-wrap break-all">
                      {member.brief}
                    </pre>
                  </section>
                )}
              </For>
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
                Approve {workers(draft().length)}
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
                    // Edits need a fresh review, which needs these slots and names.
                    void withdraw(requestId, id());
                    setApproval(undefined);
                    requestId = "";
                    setError("");
                    setManual(true);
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
        <For each={runs()} keyed={(r) => r.runId}>
          {(run) => (
            <div class="flex flex-col gap-1 border-t border-koma-border py-2">
              <div class="flex items-center gap-2">
                <button
                  type="button"
                  class="flex-1 text-left"
                  disabled={!run().tabId}
                  onClick={() => {
                    const { tabId } = run();
                    if (tabId) props.focus(tabId);
                  }}
                >
                  {run().tabName} ·{" "}
                  {run().status === "waiting_paste"
                    ? "waiting for you to paste"
                    : run().status}
                  <Show when={run().role}>
                    {" · "}
                    {run().role}
                  </Show>
                  <Show when={run().provider}>
                    {" · "}
                    {agentName(run().provider ?? "")}
                  </Show>
                  <Show when={run().model}>
                    {" · "}
                    {run().model}
                  </Show>
                  <Show when={run().complete && run().status !== "complete"}>
                    {" · complete"}
                  </Show>
                </button>
                <Show when={run().canTakeover}>
                  <Button
                    size="sm"
                    disabled={busy()}
                    variant="outline"
                    onClick={() =>
                      void act({
                        kind: "takeover",
                        runId: run().runId,
                        revision: run().revision,
                      })
                    }
                  >
                    Take over
                  </Button>
                </Show>
                <Show when={run().canReturn}>
                  <Button
                    size="sm"
                    disabled={busy()}
                    variant="outline"
                    aria-label={`Return to coordinator: ${run().tabName}`}
                    onClick={() =>
                      void act({
                        kind: "returnRun",
                        runId: run().runId,
                        revision: run().revision,
                      })
                    }
                  >
                    Return to coordinator
                  </Button>
                </Show>
                <Show when={run().canStop}>
                  <Button
                    size="sm"
                    disabled={busy()}
                    variant="outline"
                    aria-label={`Stop ${run().tabName}`}
                    onClick={() =>
                      setConfirmStop({
                        runId: run().runId,
                        tabName: run().tabName,
                        provider: run().provider,
                        revision: run().revision,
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
                  confirmStop()?.runId === run().runId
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
                      {pendingStop.provider
                        ? agentName(pendingStop.provider)
                        : "unknown agent"}? Stops the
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
              <Show when={run().status === "waiting_paste" && run().brief}>
                {(brief) => (
                  <div class="flex flex-col items-start gap-1">
                    <p class="text-koma-dim">
                      Copy the brief and paste it into this worker's terminal.
                    </p>
                    <pre class="max-h-40 w-full select-text overflow-auto whitespace-pre-wrap break-all">
                      {brief()}
                    </pre>
                    <div class="flex gap-2">
                      <CopyButton text={brief()} label="Copy brief" />
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy()}
                        onClick={() =>
                          void act({
                            kind: "dismissBrief",
                            runId: run().runId,
                            revision: run().revision,
                          })
                        }
                      >
                        I pasted it
                      </Button>
                    </div>
                  </div>
                )}
              </Show>
              <Show when={run().report}>
                <p class="select-text whitespace-pre-wrap break-all text-koma-dim">
                  {run().report}
                </p>
              </Show>
              <WorkerHandoff
                scope={scope}
                run={run()}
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
