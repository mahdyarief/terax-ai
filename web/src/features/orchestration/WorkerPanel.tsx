import { errorMessage } from "@/core/errorMessage";
import { keyedTopic } from "@/core/keyedTopic";
import { useTopic } from "@/core/state";
import { Button } from "@/ui/button";
import { createEffect, createSignal, onSettled, Show, untrack } from "solid-js";
import {
  approveGroup,
  errorText,
  newRequestId,
  withoutShown,
} from "./approveGroup";
import CoordinatorPage, { StartWorkerRow } from "./CoordinatorPage";
import StartCoordinator, { ApprovalMode } from "./StartCoordinator";
import type { StopRequest } from "./StopRequests";
import TasksPage, { DraftForm } from "./TasksPage";
import TeamSettings, { MODEL_PATTERN, type Team } from "./TeamSettings";

export type { StopRequest };

export type Member = {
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
  title?: string;
  tabName: string;
  brief: string;
  role?: string;
  skills?: string[];
  taskSkills?: string[];
  tools?: boolean;
  task?: number;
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
  | { kind: "bindCoordinator"; pane: number | null; enable?: boolean }
  | { kind: "claimProposals"; ids: string[] }
  | { kind: "decideStop"; id: string; allow: boolean }
  | { kind: "list" }
  | {
      kind: "startCoordinator";
      requestId: string;
      provider: string;
      command: string;
      resume: boolean;
    }
  | { kind: "stopCoordinator"; tabId: number }
  | { kind: "declineProposals"; ids: string[] }
  | { kind: "clearTasks" }
  | {
      kind: "setTaskStatus";
      task: number;
      revision: number;
      status: TaskStatus;
      stopWorker?: boolean;
    }
  | {
      kind: "allowSession";
      ids: string[];
      commands: string[];
      atOnce: number;
      total: number;
    }
  | { kind: "endAllow" }
  | { kind: "setApproval"; mode: "ask" | "always" };
export type Reach = "connected" | "waiting" | "missing" | "stopped_early";
export type WorkerRequest = Request & {
  spaceId: string;
  activationEpoch: number;
  bootId: string;
};
export type PasteState =
  | "typing"
  | "not_ready"
  | "question"
  | "typed"
  | "pasted";
export type Run = {
  runId: string;
  tabName: string;
  status: string;
  pasteState?: PasteState;
  title?: string;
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
  startedAt?: number;
  updatedAt?: number;
  child?: boolean;
  reach?: Reach;
  messages?: WorkerMessage[];
};
export type TaskStatus =
  | "planned"
  | "in_progress"
  | "waiting"
  | "needs_you"
  | "done"
  | "canceled";
export type TaskReason = "approval" | "question" | "stop" | "brief";
export type TaskItem = {
  id: number;
  title: string;
  status: TaskStatus;
  stored?: TaskStatus;
  note?: string;
  setBy?: string;
  revision: number;
  runs?: string[];
  reason?: TaskReason;
  createdAt?: number;
  updatedAt?: number;
};
export type WorkerMessage = {
  sender: string;
  text: string;
  artifact?: string;
};
export type FinishedTask = {
  taskId: string;
  title?: string;
  tabName?: string;
  provider?: string;
  model?: string;
  role?: string;
  state: string;
  report?: string;
  artifact?: string;
  startedAt?: number;
  endedAt?: number;
  reach?: Reach;
};
export type CoordinatorState = {
  state: "running" | "ended";
  tabId?: number;
  pane?: number;
  name?: string;
  provider?: string;
  model?: string;
  startedAt?: number;
  byHand?: boolean;
  canStop?: boolean;
  canResume?: boolean;
  paste?: string;
  pasteState?: PasteState;
  reach?: Reach;
};
export type Allowed = {
  atOnce: number;
  total: number;
  used: number;
  providers: string[];
};
export type DetectedAgent = {
  tabId: number;
  pane: number;
  title?: string;
  name: string;
  status?: string;
  provider?: string;
};
export type WorkerResult = {
  approvalId?: string;
  runs?: Run[];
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
  finished?: FinishedTask[];
  tasks?: TaskItem[];
  canSetStatus?: boolean;
  canClear?: boolean;
  canStart?: boolean;
  lastProvider?: string;
  coordinatorState?: CoordinatorState;
  approval?: "ask" | "always";
  canSetApproval?: boolean;
  allowed?: Allowed;
  canAllow?: boolean;
  tabId?: number;
  startText?: string;
};

export type WorkerSessionProps = {
  spaceId: string;
  name?: string;
  key?: string;
  activationEpoch: number;
  bootId: string;
  enabled?: boolean;
  send: (request: WorkerRequest) => Promise<WorkerResult>;
  focus?: (tabId: number) => void;
  close?: () => void;
  activePane?: number;
  worktreeRoot?: string;
  onOpenWorktree?: (path: string) => void;
  onOpenFile?: (path: string) => void;
  insert?: (tabId: number, text: string) => void;
  agents?: DetectedAgent[];
  start?: (provider: string, command: string) => void | Promise<void>;
  adopt?: (tabId: number, pane: number) => void | Promise<void>;
  setApprovalMode?: (mode: "ask" | "always") => void | Promise<void>;
  /** The approval bar is at the foot of this panel, not below the terminal. */
  barInPanel?: boolean;
};

export type WorkerPanelProps = WorkerSessionProps & {
  name: string;
  focus: (tabId: number) => void;
  close: () => void;
};

export type GroupReview = {
  ids: string[];
  shown: Member[];
  claimed?: Member[];
  requestId?: string;
  approvalId?: string;
  changed?: boolean;
  failed?: boolean;
};

const MAX_WORKERS = 3;
const defaultMembers = (): Member[] => [
  { provider: "claude", tabName: "implement", brief: "" },
  { provider: "codex", tabName: "review", brief: "" },
];
export const workers = (n: number) => `${n} ${n === 1 ? "worker" : "workers"}`;

const draftKey = (
  p: Pick<WorkerSessionProps, "bootId" | "spaceId" | "activationEpoch">,
) => JSON.stringify([p.bootId, p.spaceId, p.activationEpoch]);
export const sessionKey = draftKey;
/** Unfinished drafts of this window. Never an approval: the review runs again. */
const drafts = new Map<string, Member[]>();
/** Requests that still change a draft after their panel has closed. */
const flights = new Map<string, Promise<void>>();
/** Shared review state; the bar and the panel see the same held group. */
const groupStore = new Map<string, GroupReview>();
const [groupVersion, setGroupVersion] = createSignal(0);
/** What each group was first shown as, so a later list cannot change it silently. */
const seenGroups = new Map<string, Member[]>();
const staleSeen = new Set<string>();

function defined(result: WorkerResult): Partial<WorkerResult> {
  const kept: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(result)) {
    if (value !== undefined) kept[name] = value;
  }
  return kept as Partial<WorkerResult>;
}

function mergeCatalog(
  previous: WorkerResult | undefined,
  result: WorkerResult,
) {
  return { ...(previous ?? {}), ...defined(result) } as WorkerResult;
}

export function tabNamesValid(members: Member[]) {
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

export function modelsValid(members: Member[]) {
  return members.every(
    (m) => m.model === undefined || MODEL_PATTERN.test(m.model),
  );
}

export default function WorkerPanel(props: WorkerPanelProps) {
  // A different workspace or activation invalidates the entire approval, including late replies.
  return (
    <Show keyed when={draftKey(props)}>
      {(_key: string) => <Panel {...props} />}
    </Show>
  );
}

function Panel(props: WorkerPanelProps) {
  const session = createSession(props);
  const [tab, setTab] = createSignal<"tasks" | "coordinator">("tasks");
  const base = "agents-panel";
  const tabs = ["tasks", "coordinator"] as const;
  const liveCoordinator = () => {
    const state = session.catalog()?.coordinatorState;
    if (state) return state.state === "running";
    return session.catalog()?.coordinator !== undefined;
  };
  const hasCoordinator = () =>
    !!session.catalog()?.coordinatorState ||
    session.catalog()?.coordinator !== undefined;
  const canStart = () => {
    const result = session.catalog();
    if (!result) return false;
    if (result.canStart !== undefined) return result.canStart;
    if (result.canManage !== undefined) return result.canManage;
    return true;
  };
  const start = (provider: string, command: string) => {
    if (props.start) return props.start(provider, command);
    return session.startCoordinator(provider, command);
  };
  const adopt = (tabId: number, pane: number) => {
    if (props.adopt) return props.adopt(tabId, pane);
    return session.adopt(pane);
  };
  const approvalMode = () => session.approvalModeView();
  const lastProvider = () =>
    session.catalog()?.lastProvider ?? session.config()?.coordinator?.provider;
  const onTabKey = (event: KeyboardEvent) => {
    const index = tabs.indexOf(tab());
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
    else if (event.key === "ArrowLeft")
      next = (index + tabs.length - 1) % tabs.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabs.length - 1;
    else return;
    event.preventDefault();
    const id = tabs[next];
    setTab(id);
    document.getElementById(`${base}-tab-${id}`)?.focus();
  };
  return (
    <aside
      aria-label="Agents"
      class="flex h-full w-full max-w-full min-w-0 flex-col gap-3 overflow-x-hidden overflow-y-auto border-l border-koma-border bg-koma-panel p-3 text-xs text-koma-fg"
    >
      <Show when={session.team()}>
        {(config) => (
          <TeamSettings
            team={config()}
            discover={session.discoverSkills}
            close={() => session.setTeam(undefined)}
            save={session.saveTeam}
          />
        )}
      </Show>
      <Show when={!session.team()}>
        <header class="flex min-w-0 items-center gap-2">
          <strong
            class="min-w-0 flex-1 truncate"
            title={`Agents · ${props.name}`}
          >
            Agents · {props.name}
          </strong>
          <Button size="sm" variant="ghost" onClick={props.close}>
            Close
          </Button>
        </header>
        <div
          role="tablist"
          aria-label="Agents views"
          class="flex min-w-0 items-center gap-4 border-b border-koma-border"
        >
          {tabs.map((id) => (
            <button
              type="button"
              role="tab"
              id={`${base}-tab-${id}`}
              aria-selected={tab() === id ? "true" : "false"}
              aria-controls={`${base}-panel-${id}`}
              tabindex={tab() === id ? 0 : -1}
              class={[
                "border-b-2 px-0 py-1 text-xs",
                tab() === id
                  ? "border-koma-accent text-koma-fg"
                  : "border-transparent text-koma-dim hover:text-koma-fg",
              ]}
              onClick={() => setTab(id)}
              onKeyDown={onTabKey}
            >
              {id === "tasks" ? "Tasks" : "Coordinator"}
            </button>
          ))}
        </div>
        <Show when={tab() === "tasks"}>
          <div
            role="tabpanel"
            id={`${base}-panel-tasks`}
            aria-labelledby={`${base}-tab-tasks`}
            class="flex min-w-0 flex-col gap-3"
          >
            <Show when={!liveCoordinator()}>
              <StartCoordinator
                agents={props.agents ?? []}
                canStart={canStart()}
                lastProvider={lastProvider()}
                busy={session.busy()}
                start={start}
                adopt={adopt}
                approvalMode={approvalMode}
              />
            </Show>
            <TasksPage
              session={session}
              onOpenDraft={() => setTab("coordinator")}
            />
          </div>
        </Show>
        <Show when={tab() === "coordinator"}>
          <div
            role="tabpanel"
            id={`${base}-panel-coordinator`}
            aria-labelledby={`${base}-tab-coordinator`}
            class="flex min-w-0 flex-col gap-3"
          >
            <Show
              when={hasCoordinator()}
              fallback={
                <>
                  <StartCoordinator
                    agents={props.agents ?? []}
                    canStart={canStart()}
                    lastProvider={lastProvider()}
                    busy={session.busy()}
                    start={start}
                    adopt={adopt}
                    approvalMode={approvalMode}
                  />
                  <details class="min-w-0">
                    <summary class="cursor-pointer text-[11px] font-semibold text-koma-dim">
                      Advanced
                    </summary>
                    <div class="flex min-w-0 flex-col gap-2 pt-2">
                      <StartWorkerRow session={session} />
                    </div>
                  </details>
                </>
              }
            >
              <CoordinatorPage session={session} />
            </Show>
            <DraftForm session={session} />
          </div>
        </Show>
        <Show when={session.error()}>
          <p role="alert" class="select-text break-words text-destructive">
            {errorText(session.error())}
          </p>
        </Show>
      </Show>
    </aside>
  );
}

export type WorkerSession = ReturnType<typeof createSession>;

export function createSession(props: WorkerSessionProps) {
  const scope = untrack(() => ({
    spaceId: props.spaceId,
    activationEpoch: props.activationEpoch,
    bootId: props.bootId,
  }));
  const key = draftKey(scope);
  const kept = drafts.get(key);
  // Also used to withdraw a review while the panel closes.
  const send = untrack(() => props.send);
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
  const [config, setConfig] = createSignal<Team>();
  const [catalog, setCatalog] = createSignal<WorkerResult>();
  const [briefs, setBriefs] = createSignal<string[]>([]);
  const [reviewed, setReviewed] = createSignal<Member[]>([]);
  const [error, setError] = createSignal("");
  // The draft holds input that exists nowhere else, so dropping it needs a yes.
  const [touched, setTouched] = createSignal(!!kept);
  const [confirmDiscard, setConfirmDiscard] = createSignal(false);
  const [formOpen, setFormOpen] = createSignal(!!kept);
  const [continueLabel, setContinueLabel] = createSignal<string>();
  const group = () => {
    groupVersion();
    return groupStore.get(key);
  };
  const setGroup = (
    next:
      | GroupReview
      | undefined
      | ((previous: GroupReview | undefined) => GroupReview | undefined),
  ) => {
    const previous = groupStore.get(key);
    const value = typeof next === "function" ? next(previous) : next;
    if (value) groupStore.set(key, value);
    else groupStore.delete(key);
    setGroupVersion((n) => n + 1);
  };
  const seenKey = (ids: string[]) => `${key}\u0001${ids.join("\u0000")}`;
  function shownFor(ids: string[], members: Member[]) {
    const k = seenKey(ids);
    const keptShown = seenGroups.get(k);
    if (keptShown) return keptShown;
    const copy = members.map((member) => ({ ...member }));
    seenGroups.set(k, copy);
    return copy;
  }
  function setShown(ids: string[], members: Member[]) {
    seenGroups.set(
      seenKey(ids),
      members.map((member) => ({ ...member })),
    );
  }
  function refreshShown(ids: string[]) {
    staleSeen.add(seenKey(ids));
  }
  function forgetShown(ids: string[]) {
    seenGroups.delete(seenKey(ids));
  }
  let manualRequestId = "";
  let startKey = "";
  let startRequestId = "";
  let generation = 0;
  let groupOwned = false;
  // Solid may batch two clicks before the disabled state is committed.
  let pending: string | undefined;
  let alive = true;
  let listing = false;
  let listNeeded = false;
  /** Shown while the host could not be reached for the list. */
  let unreached: string | undefined;
  let listed = 0;

  function applyResult(result: WorkerResult) {
    if (result.runs) setRuns(result.runs);
    setCatalog((previous) => mergeCatalog(previous, result));
  }

  /** Reads the list when nothing else is in flight; later calls join into one. */
  async function relist() {
    if (!alive || pending || listing || !listNeeded) return;
    listNeeded = false;
    listing = true;
    const current = generation;
    const seen = listed;
    try {
      const result = await send({ ...scope, kind: "list" });
      if (unreached && untrack(error) === unreached) setError("");
      unreached = undefined;
      if (current === generation) showList(result);
      // An action overtook this reply, and it did not list by itself.
      else if (seen === listed) listNeeded = true;
    } catch (e) {
      // An error during a review would offer to drop the approval.
      if (current === generation && !approval() && !group())
        setError(errorMessage(e));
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
  function showList(result: WorkerResult) {
    listed++;
    if (staleSeen.size) {
      for (const stale of staleSeen) seenGroups.delete(stale);
      staleSeen.clear();
    }
    setRuns(result.runs ?? []);
    setCatalog(result);
    if (result.team) setConfig(result.team);
    // Drop questions about something that has changed or gone meanwhile.
    setConfirmStop((stop) =>
      (result.runs ?? []).some(
        (r) => r.runId === stop?.runId && r.revision === stop.revision,
      )
        ? stop
        : undefined,
    );
    syncHeldDraft(result);
  }
  const workspaceTopic = useTopic("workspace") as {
    value?: {
      spaces?: {
        id?: string;
        orchestration?: { enabled?: boolean };
      }[];
    };
  };
  const spaceOn = () => {
    if (props.enabled !== undefined) return props.enabled;
    const space = workspaceTopic.value?.spaces?.find(
      (item) => item.id === scope.spaceId,
    );
    return space?.orchestration?.enabled ?? true;
  };
  const topic = keyedTopic(
    () => (spaceOn() ? `workers:${scope.spaceId}` : null),
    (name) =>
      useTopic(name) as {
        value?: { activationEpoch: number; revision: number };
      },
  );
  const revision = () => {
    const value = topic()?.value;
    return value?.activationEpoch === scope.activationEpoch
      ? value.revision
      : undefined;
  };
  // The first list covers a revision that is already known here.
  let seenRevision = untrack(revision);
  createEffect(revision, (next) => {
    if (next === undefined) {
      seenRevision = undefined;
      return;
    }
    if (next === seenRevision) return;
    seenRevision = next;
    listNeeded = true;
    void relist();
  });
  onSettled(() => {
    listNeeded = true;
    const flight = flights.get(key);
    if (flight) {
      // A panel that closed during a claim or approve still owns the draft.
      pending = "approve";
      setBusy(true);
      void flight.then(() => {
        if (!alive) return;
        const late = drafts.get(key);
        setDraft(late ?? defaultMembers());
        setTouched(!!late);
        setFormOpen(!!late);
        pending = undefined;
        setBusy(false);
        void relist();
      });
    }
    void relist();
    return () => {
      alive = false;
      generation++;
      const held = untrack(group);
      if (
        pending !== "approve" &&
        pending !== "cancel" &&
        pending !== "approveGroup"
      ) {
        if (groupOwned) {
          if (held?.approvalId && held.requestId)
            void withdraw(held.requestId, held.approvalId);
        } else if (untrack(approval)) {
          void withdraw(manualRequestId, untrack(approval));
        }
      }
    };
  });
  /** Frees the reserved slots; if this fails the review simply expires. */
  async function withdraw(requestId: string, approvalId?: string) {
    if (!approvalId) return;
    try {
      await send({ ...scope, kind: "cancel", requestId, approvalId });
    } catch {}
  }
  function releaseGroup() {
    const held = untrack(group);
    if (!held) return;
    forgetShown(held.ids);
    setGroup(undefined);
  }
  function dropGroup() {
    const held = untrack(group);
    if (!held) return;
    if (held.approvalId && held.requestId && !held.failed)
      void withdraw(held.requestId, held.approvalId);
    releaseGroup();
  }
  /** Drops a held group once its claimed draft is gone or decided elsewhere. */
  function syncHeldDraft(result?: WorkerResult) {
    const held = untrack(group);
    if (!held) return;
    if (held.claimed && drafts.get(key) !== held.claimed) {
      dropGroup();
      return;
    }
    if (result) {
      const ids = new Set(held.ids);
      if ((result.proposals ?? []).some((item) => ids.has(item.id)))
        dropGroup();
    }
  }
  /** Space switch: leave nothing behind for the old key. */
  function clearGroup() {
    const held = groupStore.get(key);
    if (held) {
      forgetShown(held.ids);
      groupStore.delete(key);
      setGroupVersion((n) => n + 1);
    }
    const prefix = `${key}\u0001`;
    for (const seen of [...seenGroups.keys()])
      if (seen.startsWith(prefix)) seenGroups.delete(seen);
    for (const stale of [...staleSeen])
      if (stale.startsWith(prefix)) staleSeen.delete(stale);
  }
  function edit(members: Member[]) {
    manualRequestId = "";
    setTouched(true);
    setDraft(members);
    setFormOpen(true);
    drafts.set(key, members);
    syncHeldDraft();
  }
  function updateDraft(transform: (members: Member[]) => Member[]) {
    manualRequestId = "";
    setTouched(true);
    setFormOpen(true);
    setDraft((previous) => {
      const next = transform(previous);
      drafts.set(key, next);
      return next;
    });
    syncHeldDraft();
  }
  function startDraft(members: Member[]) {
    edit(members);
  }
  function discard() {
    manualRequestId = "";
    drafts.delete(key);
    if (group()?.claimed) dropGroup();
    setConfirmDiscard(false);
    setTouched(false);
    setDraft(defaultMembers());
    setFormOpen(true);
  }
  async function act(request: Request) {
    if (pending) return;
    const done = perform(request);
    if (request.kind !== "approve" && request.kind !== "claimProposals")
      return done;
    flights.set(key, done);
    await done;
    if (flights.get(key) === done) flights.delete(key);
  }
  async function perform(request: Request) {
    pending = request.kind;
    setConfirmStop(undefined);
    setConfirmDiscard(false);
    const current = ++generation;
    setBusy(true);
    setError("");
    if (request.kind === "list") {
      // Sent now, so it covers every earlier change and any overtaken list.
      listNeeded = false;
      listed++;
    }
    try {
      const result = await send({ ...scope, ...request });
      // The host no longer lists claimed proposals, so the draft is their only
      // copy: keep it before anything else, also when the panel has closed.
      const claimed =
        request.kind === "claimProposals"
          ? result.members?.map(withoutShown)
          : undefined;
      if (claimed?.length) drafts.set(key, claimed);
      if (request.kind === "approve") drafts.delete(key);
      if (claimed?.length || request.kind === "approve") syncHeldDraft();
      if (current !== generation) {
        if (request.kind === "reserve")
          void withdraw(request.requestId, result.approvalId);
        return;
      }
      if (request.kind === "list") showList(result);
      else applyResult(result);
      if (request.kind === "settings") {
        setTeam(result.team);
        if (result.team) setConfig(result.team);
      }
      if (request.kind === "reserve") {
        setReviewed(result.members ?? []);
        setApproval(result.approvalId);
        setBriefs(result.briefs ?? []);
        if (group()?.claimed) dropGroup();
      }
      if (request.kind === "claimProposals") {
        if (!claimed?.length) throw new Error("No proposals returned");
        edit(claimed);
        manualRequestId = newRequestId();
        forgetShown(request.ids);
        setCatalog(
          (c) =>
            c && {
              ...c,
              proposals: c.proposals?.filter(
                (p) => !request.ids.includes(p.id),
              ),
            },
        );
        try {
          const reserved = await send({
            ...scope,
            kind: "reserve",
            requestId: manualRequestId,
            members: claimed,
          });
          if (current !== generation) {
            void withdraw(manualRequestId, reserved.approvalId);
            return;
          }
          applyResult(reserved);
          setReviewed(reserved.members ?? result.members ?? []);
          setApproval(reserved.approvalId);
          setBriefs(reserved.briefs ?? []);
        } catch (e) {
          if (current === generation) setFormOpen(true);
          throw e;
        }
      }
      if (
        request.kind === "bindCoordinator" ||
        request.kind === "setTaskStatus" ||
        request.kind === "decideStop" ||
        request.kind === "startCoordinator" ||
        request.kind === "stopCoordinator" ||
        request.kind === "declineProposals" ||
        request.kind === "clearTasks" ||
        request.kind === "endAllow" ||
        request.kind === "saveSettings"
      )
        listNeeded = true;
      if (request.kind === "bindCoordinator" && request.enable) {
        if (
          result.startText !== undefined &&
          result.tabId !== undefined &&
          props.insert
        )
          props.insert(result.tabId, result.startText);
      }
      if (request.kind === "startCoordinator") {
        startKey = "";
        startRequestId = "";
        if (result.tabId !== undefined) props.focus?.(result.tabId);
      }
      if (request.kind === "declineProposals") {
        const ids = request.ids;
        setCatalog(
          (c) =>
            c && {
              ...c,
              proposals: c.proposals?.filter((p) => !ids.includes(p.id)),
            },
        );
        forgetShown(ids);
        setGroup((g) =>
          g && g.ids.every((id) => ids.includes(id)) ? undefined : g,
        );
      }
      if (request.kind === "clearTasks") {
        setCatalog((c) => c && { ...c, finished: result.finished ?? [] });
      }
      if (request.kind === "endAllow") {
        setCatalog((c) => c && { ...c, allowed: result.allowed });
      }
      if (request.kind === "saveSettings") {
        setTeam(undefined);
      }
      if (request.kind === "approve" || request.kind === "cancel") {
        setApproval(undefined);
        manualRequestId = "";
        if (request.kind === "approve") {
          setTouched(false);
          setDraft(
            draft().map((m) => ({
              ...m,
              brief: "",
              title: undefined,
              taskSkills: undefined,
              origin: undefined,
            })),
          );
          if (group()?.claimed) releaseGroup();
        } else {
          setFormOpen(true);
          if (group()?.claimed) releaseGroup();
        }
      }
    } catch (e) {
      if (current !== generation) return;
      setError(errorText(e));
      // A partial launch may have escaped; read current runs once, never retry the launch.
      if (request.kind === "approve") {
        syncHeldDraft();
        listNeeded = true;
      }
      if (request.kind === "setTaskStatus") listNeeded = true;
      if (request.kind === "declineProposals") {
        const held = untrack(group);
        if (!held?.claimed && !held?.approvalId) {
          setGroup(undefined);
          listNeeded = true;
        }
      }
    } finally {
      pending = undefined;
      setBusy(false);
      void relist();
    }
  }
  function review() {
    if (pending) return;
    manualRequestId ||= newRequestId();
    void act({
      kind: "reserve",
      requestId: manualRequestId,
      members: draft().map(withoutShown),
    });
  }
  function approveDraft() {
    const id = approval();
    if (!id || pending) return;
    return act({
      kind: "approve",
      members: draft().map(withoutShown),
      requestId: manualRequestId,
      approvalId: id,
    });
  }
  function cancelDraft() {
    const id = approval();
    if (!id || pending) return;
    return act({
      kind: "cancel",
      requestId: manualRequestId,
      approvalId: id,
    });
  }
  function editDraftReview() {
    const id = approval();
    if (id) void withdraw(manualRequestId, id);
    if (group()?.claimed) releaseGroup();
    setApproval(undefined);
    manualRequestId = "";
    setError("");
    setFormOpen(true);
  }
  function update(i: number, patch: Partial<Member>) {
    updateDraft((members) =>
      members.map((m, j) => (j === i ? { ...m, ...patch } : m)),
    );
  }
  function addWorker() {
    updateDraft((members) => {
      if (members.length >= MAX_WORKERS) return members;
      const taken = new Set(members.map((m) => m.tabName.trim().toLowerCase()));
      let n = members.length + 1;
      while (taken.has(`worker-${n}`)) n++;
      return [
        ...members,
        { provider: "claude", tabName: `worker-${n}`, brief: "" },
      ];
    });
  }
  function removeWorker(i: number) {
    updateDraft((members) =>
      members.length <= 1 ? members : members.filter((_, j) => j !== i),
    );
  }
  function confirmStopRun() {
    const pendingStop = confirmStop();
    if (!pendingStop) return;
    setConfirmStop(undefined);
    const run = runs().find((r) => r.runId === pendingStop.runId);
    if (!run || !run.canStop || run.revision !== pendingStop.revision) return;
    void act({
      kind: "stopRun",
      runId: run.runId,
      revision: run.revision,
    });
  }
  function startCoordinator(provider: string, command: string, resume = false) {
    const nextKey = `${provider}\u0000${command}\u0000${resume ? "1" : "0"}`;
    if (startKey !== nextKey) {
      startKey = nextKey;
      startRequestId = newRequestId();
    }
    return act({
      kind: "startCoordinator",
      requestId: startRequestId,
      provider,
      command,
      resume,
    });
  }
  function adopt(pane: number) {
    return act({ kind: "bindCoordinator", pane, enable: true });
  }
  async function stopCoordinator(tabId: number) {
    await act({ kind: "stopCoordinator", tabId });
  }
  async function replaceCoordinator(
    tabId: number,
    provider: string,
    command: string,
  ) {
    if (pending) return;
    pending = "replaceCoordinator";
    const current = ++generation;
    setBusy(true);
    setError("");
    try {
      const stopped = await send({ ...scope, kind: "stopCoordinator", tabId });
      if (current !== generation) return;
      applyResult(stopped);
      const requestId = newRequestId();
      startKey = "";
      startRequestId = "";
      const started = await send({
        ...scope,
        kind: "startCoordinator",
        requestId,
        provider,
        command,
        resume: false,
      });
      if (current !== generation) return;
      applyResult(started);
      if (started.tabId !== undefined) props.focus?.(started.tabId);
      listNeeded = true;
    } catch (e) {
      if (current === generation) setError(errorText(e));
    } finally {
      pending = undefined;
      setBusy(false);
      if (alive) void relist();
    }
  }
  async function changeApproval(mode: "ask" | "always") {
    if (pending) return;
    pending = "setApproval";
    const current = ++generation;
    setBusy(true);
    try {
      let result: WorkerResult | undefined;
      if (props.setApprovalMode) {
        await props.setApprovalMode(mode);
      } else {
        result = await send({ ...scope, kind: "setApproval", mode });
      }
      if (current !== generation) return;
      if (result?.runs) setRuns(result.runs);
      const next = mergeCatalog(catalog(), result ?? {});
      next.approval = result?.approval ?? mode;
      if (mode === "always") next.allowed = result?.allowed;
      setCatalog(next);
    } finally {
      pending = undefined;
      setBusy(false);
    }
  }
  function declineProposals(ids: string[]) {
    return act({ kind: "declineProposals", ids });
  }
  function clearTasks() {
    return act({ kind: "clearTasks" });
  }
  function setTaskStatus(
    task: number,
    revision: number,
    status: TaskStatus,
    stopWorker?: boolean,
  ) {
    return act({
      kind: "setTaskStatus",
      task,
      revision,
      status,
      ...(stopWorker ? { stopWorker: true } : {}),
    });
  }
  function startFromTask(
    item: {
      title?: string;
      tabName?: string;
      provider?: string;
      model?: string;
      role?: string | null;
      id?: string;
      task?: number;
    },
    fallbackProvider: string,
  ) {
    setContinueLabel(item.title?.trim() || item.tabName || "this task");
    startDraft([
      {
        provider: item.provider ?? fallbackProvider,
        model: item.model,
        role: item.role ?? undefined,
        title: item.title,
        origin: item.id,
        task: item.task,
        tabName: item.tabName || "worker-1",
        brief: "",
      },
    ]);
  }
  function endAllow() {
    return act({ kind: "endAllow" });
  }
  async function approveProposals(
    ids: string[],
    shown: Member[],
    allow: boolean,
  ) {
    if (pending) return;
    pending = "approveGroup";
    setConfirmStop(undefined);
    setConfirmDiscard(false);
    const current = ++generation;
    setBusy(true);
    setError("");
    groupOwned = true;
    const existing = group();
    const same =
      !!existing &&
      existing.ids.length === ids.length &&
      existing.ids.every((id, i) => id === ids[i]);
    const requestId = (same && existing?.requestId) || newRequestId();
    let state: GroupReview =
      same && existing ? { ...existing, requestId } : { ids, shown, requestId };
    setGroup(state);
    const work = (async () => {
      try {
        const outcome = await approveGroup({
          send,
          scope,
          ids,
          shown: state.shown,
          requestId,
          approvalId: state.approvalId,
          claimed: state.claimed,
          allow: allow && !state.claimed && !state.approvalId,
          isCurrent: () => current === generation,
          onDraft: (members) => {
            drafts.set(key, members);
            state = { ...state, claimed: members };
            if (current === generation) {
              setDraft(members);
              setTouched(true);
              setGroup(state);
            }
          },
          onAllow: (result) => {
            if (current === generation) applyResult(result);
          },
          onReserved: (result, reqId, appId) => {
            state = {
              ...state,
              requestId: reqId,
              approvalId: appId,
              failed: false,
              claimed: state.claimed ?? result.members?.map(withoutShown),
            };
            if (current === generation) {
              setGroup(state);
              if (result.runs) setRuns(result.runs);
              setReviewed(result.members ?? drafts.get(key) ?? []);
              setApproval(appId);
              setBriefs(result.briefs ?? []);
            }
          },
          withdraw: (reqId, appId) => void withdraw(reqId, appId),
        });
        if (outcome.outcome === "approved") {
          drafts.delete(key);
          if (current !== generation) return;
          forgetShown(ids);
          setGroup(undefined);
          setApproval(undefined);
          manualRequestId = "";
          setReviewed([]);
          setBriefs([]);
          setTouched(false);
          setDraft(
            draft().map((m) => ({
              ...m,
              brief: "",
              title: undefined,
              taskSkills: undefined,
              origin: undefined,
            })),
          );
          setCatalog(
            (c) =>
              c && {
                ...c,
                proposals: c.proposals?.filter((p) => !ids.includes(p.id)),
              },
          );
          applyResult(outcome.result);
          return;
        }
        if (outcome.outcome === "stale") {
          if (outcome.claimed) {
            drafts.set(key, outcome.claimed);
            if (current !== generation) return;
            state = { ...state, claimed: outcome.claimed };
            setGroup(state);
          }
          return;
        }
        if (outcome.outcome === "stale_context") {
          refreshShown(ids);
          setGroup(undefined);
          listNeeded = true;
          return;
        }
        state = {
          ...state,
          shown: outcome.members,
          changed: true,
          failed: false,
          requestId: outcome.requestId,
          approvalId: outcome.approvalId,
        };
        if (current !== generation) return;
        setShown(ids, outcome.members);
        setGroup(state);
        setReviewed(outcome.members);
        if (outcome.result.runs) setRuns(outcome.result.runs);
      } catch (e) {
        if (current !== generation) return;
        setError(errorText(e));
        if (state.claimed && !state.approvalId) {
          // Reserve failed after the claim: keep the draft and open its form.
          setFormOpen(true);
          setDraft(state.claimed);
          setTouched(true);
        } else if (state.approvalId) {
          // A partial launch may have escaped; read runs once, never retry it.
          state = { ...state, failed: true };
          setGroup(state);
          listNeeded = true;
        } else {
          // Nothing was claimed here, so the group may be gone.
          forgetShown(ids);
          setGroup(undefined);
          listNeeded = true;
        }
      } finally {
        pending = undefined;
        setBusy(false);
        if (alive) void relist();
      }
    })();
    flights.set(key, work);
    await work;
    if (flights.get(key) === work) flights.delete(key);
  }
  async function saveTeam(team: Team) {
    const result = await send({ ...scope, kind: "saveSettings", team });
    const saved = result.team ?? team;
    setConfig(saved);
    manualRequestId = "";
    setTeam(undefined);
    applyResult(result);
    setCatalog((c) => c && { ...c, team: saved });
    listNeeded = true;
    if (alive) void relist();
  }
  async function loadConfig() {
    if (config() || !catalog()?.canManage) return;
    try {
      const result = await send({ ...scope, kind: "settings" });
      if (result.team) setConfig(result.team);
    } catch (e) {
      setError(errorText(e));
    }
  }
  async function saveConfigTeam(next: Team) {
    try {
      const result = await send({ ...scope, kind: "saveSettings", team: next });
      const saved = result.team ?? next;
      setConfig(saved);
      applyResult(result);
      setCatalog((c) => c && { ...c, team: saved });
      listNeeded = true;
      if (alive) void relist();
      return saved;
    } catch (e) {
      setError(errorText(e));
      throw e;
    }
  }
  async function discoverSkills() {
    return (await send({ ...scope, kind: "discoverSkills" })).discovered ?? [];
  }

  return {
    props,
    scope,
    key,
    send,
    draft,
    setDraft,
    runs,
    setRuns,
    approval,
    confirmStop,
    setConfirmStop,
    busy,
    team,
    setTeam,
    config,
    setConfig,
    catalog,
    briefs,
    reviewed,
    error,
    setError,
    touched,
    confirmDiscard,
    setConfirmDiscard,
    formOpen,
    setFormOpen,
    continueLabel,
    setContinueLabel,
    group,
    shownFor,
    clearGroup,
    edit,
    startDraft,
    discard,
    update,
    addWorker,
    removeWorker,
    review,
    approveDraft,
    cancelDraft,
    editDraftReview,
    act,
    confirmStopRun,
    startCoordinator,
    adopt,
    stopCoordinator,
    replaceCoordinator,
    changeApproval,
    declineProposals,
    clearTasks,
    setTaskStatus,
    startFromTask,
    endAllow,
    approveProposals,
    saveTeam,
    loadConfig,
    saveConfigTeam,
    discoverSkills,
    tabNamesValid,
    modelsValid,
    workers,
    focus: (tabId: number) => {
      if (props.barInPanel) props.close?.(); // it would hide the tab
      props.focus?.(tabId);
    },
    onOpenFile:
      props.onOpenFile &&
      ((path: string) => {
        if (props.barInPanel) props.close?.(); // it would hide the file
        props.onOpenFile?.(path);
      }),
    onOpenWorktree: props.onOpenWorktree,
    worktreeRoot: () => props.worktreeRoot,
    insert: props.insert,
    activePane: () => props.activePane,
    approvalModeView: () => {
      const result = catalog();
      return (
        <ApprovalMode
          approval={result?.approval}
          canSetApproval={result?.canSetApproval}
          onChange={changeApproval}
        />
      );
    },
  };
}
