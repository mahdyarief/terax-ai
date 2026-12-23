import { errorMessage } from "@/core/errorMessage";
import { hasFullAccess } from "@/core/remoteWorkspace";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  Show,
} from "solid-js";

export type UsageSnapshot = {
  enabled: boolean;
  partial: boolean;
  updatedAt: number;
  clients: {
    provider: string;
    installed: boolean;
    version: string | null;
    auth: string;
    quotas: {
      windowMinutes: number;
      usedPercent: number;
      resetsAt: number | null;
      at: number;
      label?: string | null;
    }[];
    quotaNote?: string | null;
    quotaPending?: boolean;
    inventoryPending?: boolean;
  }[];
  rows: {
    at: number;
    provider: string;
    session: string;
    worker: string | null;
    model: string;
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    costMicros: number | null;
    estimatedCostMicros?: number | null;
    rateVersion?: string | null;
  }[];
};

type Action = "read" | "refresh" | "enable" | "disable" | "clear";
type Range = "day" | "week" | "month" | "custom";

const button =
  "inline-flex h-7 shrink-0 items-center justify-center rounded-md border border-koma-border bg-koma-bg px-2 text-xs text-koma-fg transition-colors hover:bg-koma-hover disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline focus-visible:outline-1 focus-visible:outline-koma-accent";
const field =
  "min-w-0 border border-koma-border bg-koma-bg px-1.5 py-1 text-xs text-koma-fg";

const countFormat = new Intl.NumberFormat("en-US");
const percentFormat = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 1,
});
const usdFormat = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});
const dateTimeFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

function formatCount(value: number) {
  return countFormat.format(value);
}

function formatCost(micros: number | null) {
  return micros == null ? "unavailable" : usdFormat.format(micros / 1_000_000);
}

function estimateLabel(row: UsageSnapshot["rows"][number]) {
  if (row.estimatedCostMicros == null) return "Estimated unavailable";
  const rate = row.rateVersion ? ` · rate ${row.rateVersion}` : "";
  return `Estimated ${usdFormat.format(row.estimatedCostMicros / 1_000_000)} · not billed${rate}`;
}

function formatPercent(value: number) {
  return percentFormat.format(value);
}

function formatDateTime(ms: number) {
  return dateTimeFormat.format(ms);
}

function formatWindow(minutes: number) {
  if (minutes > 0 && minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes > 0 && minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

function authLabel(auth: string, hasQuota: boolean) {
  if (hasQuota) return "Signed in";
  const value = auth.trim().toLowerCase();
  if (value === "authenticated") return "Signed in";
  if (value === "notauthenticated") return "Not signed in";
  return "";
}

function providerName(provider: string) {
  const id = provider.trim().toLowerCase();
  if (id === "claude") return "Claude";
  if (id === "codex") return "Codex";
  if (id === "agy") return "agy";
  return provider;
}

function windowLabel(quota: { windowMinutes: number; label?: string | null }) {
  const base = `${formatWindow(quota.windowMinutes)} window`;
  const label = quota.label?.trim();
  return label ? `${base} · ${label}` : base;
}

function quotaSentence(client: {
  provider: string;
  quotaNote?: string | null;
}) {
  const note = client.quotaNote?.trim();
  if (note) return note;
  return "No quota reported yet.";
}

function quotaAsOf(quotas: { at: number }[]) {
  return Math.max(...quotas.map((quota) => quota.at));
}

const POLL_MS = 1000;
const REFRESH_MS = 15 * 60 * 1000;

function pageVisible() {
  return (
    typeof document === "undefined" || document.visibilityState !== "hidden"
  );
}

function isDenied(error: unknown) {
  const code =
    error &&
    typeof error === "object" &&
    typeof (error as { code?: unknown }).code === "string"
      ? (error as { code: string }).code
      : "";
  const name = error instanceof Error ? error.name : "";
  const text = `${name} ${code} ${errorMessage(error)}`;
  return /\b(denied|forbidden|permission|unauthori[sz]ed|not allowed)\b/i.test(
    text,
  );
}

function pad(value: number) {
  return String(value).padStart(2, "0");
}

function localDateInput(ms: number) {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function parseDateInput(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const date = new Date(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
  );
  return Number.isNaN(date.getTime()) ? null : date.getTime();
}

function addLocalDays(ms: number, days: number) {
  const date = new Date(ms);
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() + days,
  ).getTime();
}

function unique(sorted: string[]) {
  return [...new Set(sorted)].sort((a, b) => a.localeCompare(b));
}

export type UsagePanelProps = {
  spaceId: string;
  remote: boolean;
  close: () => void;
  request: (spaceId: string, action: Action) => Promise<UsageSnapshot>;
};
export default function UsagePanel(props: UsagePanelProps) {
  const canCollect = () => !props.remote || hasFullAccess();
  const [snapshot, setSnapshot] = createSignal<UsageSnapshot>();
  const [busy, setBusy] = createSignal<Action | null>(null);
  const [error, setError] = createSignal("");
  const [denied, setDenied] = createSignal(false);
  const [range, setRange] = createSignal<Range>("day");
  const initialDay = localDateInput(Date.now());
  const [customFrom, setCustomFrom] = createSignal(initialDay);
  const [customTo, setCustomTo] = createSignal(initialDay);
  const [provider, setProvider] = createSignal("");
  const [model, setModel] = createSignal("");
  const [session, setSession] = createSignal("");
  const [worker, setWorker] = createSignal("");
  const [confirmClear, setConfirmClear] = createSignal(false);

  let generation = 0;
  let mounted = true;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let quiet = false;

  function clearPoll() {
    if (pollTimer !== undefined) {
      clearTimeout(pollTimer);
      pollTimer = undefined;
    }
  }

  function hasPending() {
    return (
      snapshot()?.clients.some(
        (client) => client.quotaPending || client.inventoryPending,
      ) ?? false
    );
  }

  function pendingIn(known: UsageSnapshot) {
    return known.clients.some(
      (client) => client.quotaPending || client.inventoryPending,
    );
  }

  function schedulePoll(known?: UsageSnapshot) {
    clearPoll();
    const pending = known ? pendingIn(known) : hasPending();
    if (!mounted || !pageVisible() || !pending) return;
    pollTimer = setTimeout(() => {
      pollTimer = undefined;
      void quietLoad();
    }, POLL_MS);
  }

  async function quietLoad() {
    if (!mounted || quiet || denied()) return;
    if (busy()) {
      schedulePoll();
      return;
    }
    const id = generation;
    quiet = true;
    let nextSnapshot: UsageSnapshot | undefined;
    let stop = false;
    try {
      const next = await props.request(props.spaceId, "read");
      if (id !== generation || !mounted) return;
      nextSnapshot = next;
      setSnapshot(next);
      setError("");
    } catch (caught) {
      if (id !== generation || !mounted) return;
      if (isDenied(caught)) {
        stop = true;
        setSnapshot(undefined);
        setDenied(true);
        setError("");
      }
    } finally {
      quiet = false;
      if (!mounted) {
        clearPoll();
      } else if (stop) {
        clearPoll();
      } else if (id === generation) {
        schedulePoll(nextSnapshot);
      }
    }
  }

  async function load(spaceId: string, action: Action) {
    const id = ++generation;
    clearPoll();
    setBusy(action);
    try {
      const next = await props.request(spaceId, action);
      if (id !== generation || !mounted) return;
      setSnapshot(next);
      setDenied(false);
      setError("");
      schedulePoll(next);
    } catch (caught) {
      if (id !== generation || !mounted) return;
      clearPoll();
      if (isDenied(caught)) {
        setSnapshot(undefined);
        setDenied(true);
        setError("");
      } else {
        setError(errorMessage(caught));
      }
    } finally {
      if (id === generation) setBusy(null);
    }
  }

  const onVisibility = () => {
    if (!mounted) return;
    if (pageVisible()) void quietLoad();
    else clearPoll();
  };
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibility);
  }
  const refreshTimer = setInterval(() => {
    if (mounted && pageVisible() && !denied()) void quietLoad();
  }, REFRESH_MS);

  onCleanup(() => {
    generation++;
    mounted = false;
    clearPoll();
    clearInterval(refreshTimer);
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibility);
    }
  });

  createEffect(
    () => props.spaceId,
    (spaceId) => {
      setSnapshot(undefined);
      setError("");
      setDenied(false);
      setConfirmClear(false);
      setProvider("");
      setModel("");
      setSession("");
      setWorker("");
      void load(spaceId, "read");
    },
  );

  async function act(action: Action) {
    if (busy()) return;
    setConfirmClear(false);
    await load(props.spaceId, action);
  }

  const bounds = createMemo<[number, number]>(() => {
    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth();
    const day = now.getDate();
    const startOfDay = new Date(year, month, day).getTime();
    if (range() === "day")
      return [startOfDay, new Date(year, month, day + 1).getTime()];
    if (range() === "week") {
      const offset = (now.getDay() + 6) % 7;
      return [
        new Date(year, month, day - offset).getTime(),
        new Date(year, month, day - offset + 7).getTime(),
      ];
    }
    if (range() === "month")
      return [
        new Date(year, month, 1).getTime(),
        new Date(year, month + 1, 1).getTime(),
      ];
    const from = parseDateInput(customFrom());
    const to = parseDateInput(customTo());
    const start = from ?? -Infinity;
    const end = to == null ? Infinity : addLocalDays(to, 1);
    return [start > end ? Infinity : start, end];
  });

  const options = createMemo(() => {
    const rows = snapshot()?.rows ?? [];
    return {
      providers: unique(rows.map((row) => row.provider)),
      models: unique(rows.map((row) => row.model)),
      sessions: unique(rows.map((row) => row.session)),
      workers: unique(
        rows.flatMap((row) => (row.worker == null ? [] : [row.worker])),
      ),
    };
  });

  const filtered = createMemo(() => {
    const rows = snapshot()?.rows ?? [];
    const [start, end] = bounds();
    const selectedProvider = provider();
    const selectedModel = model();
    const selectedSession = session();
    const selectedWorker = worker();
    return rows.filter(
      (row) =>
        row.at >= start &&
        row.at < end &&
        (!selectedProvider || row.provider === selectedProvider) &&
        (!selectedModel || row.model === selectedModel) &&
        (!selectedSession || row.session === selectedSession) &&
        (!selectedWorker || row.worker === selectedWorker),
    );
  });

  const totals = createMemo(() => {
    const rows = filtered();
    let input = 0;
    let output = 0;
    let cacheRead = 0;
    let cacheWrite = 0;
    let knownCost = 0;
    let knownCount = 0;
    for (const row of rows) {
      input += row.input;
      output += row.output;
      cacheRead += row.cacheRead;
      cacheWrite += row.cacheWrite;
      if (row.costMicros != null) {
        knownCost += row.costMicros;
        knownCount++;
      }
    }
    const cost =
      knownCount === 0
        ? "Cost unavailable"
        : knownCount === rows.length
          ? `Cost ${usdFormat.format(knownCost / 1_000_000)}`
          : `Cost ${usdFormat.format(knownCost / 1_000_000)} (${rows.length - knownCount} unavailable)`;
    let estimate = 0;
    let estimateCount = 0;
    let estimateUnknown = 0;
    let estimateRate: string | null = null;
    for (const row of rows) {
      if (row.costMicros != null) continue;
      if (row.estimatedCostMicros != null) {
        estimate += row.estimatedCostMicros;
        estimateCount++;
        if (
          row.rateVersion &&
          (!estimateRate || estimateRate === row.rateVersion)
        )
          estimateRate = row.rateVersion;
        else if (row.rateVersion && estimateRate !== row.rateVersion)
          estimateRate = "mixed";
      } else {
        estimateUnknown++;
      }
    }
    const estimatedCost =
      estimateCount === 0
        ? estimateUnknown > 0
          ? "Estimated unavailable"
          : null
        : `Estimated ${usdFormat.format(estimate / 1_000_000)} · not billed${
            estimateRate ? ` · rate ${estimateRate}` : ""
          }${estimateUnknown > 0 ? ` (${estimateUnknown} unavailable)` : ""}`;
    return {
      input,
      output,
      cacheRead,
      cacheWrite,
      cost,
      estimatedCost,
    };
  });

  const quotaReset = (quota: {
    windowMinutes: number;
    usedPercent: number;
    resetsAt: number | null;
    at: number;
  }) => {
    if (quota.resetsAt == null) return "Reset time unavailable";
    if (
      !Number.isFinite(quota.resetsAt) ||
      quota.resetsAt > 8_640_000_000_000_000
    )
      return "Reset time unavailable";
    if (quota.resetsAt <= Date.now()) return "Reset time passed";
    return `Resets ${formatDateTime(quota.resetsAt)}`;
  };

  return (
    <aside
      aria-label="Usage"
      aria-busy={busy() ? "true" : "false"}
      class="flex h-full w-full min-w-0 flex-col gap-3 overflow-auto bg-koma-panel p-3 text-xs text-koma-fg"
    >
      <header class="flex items-center gap-2">
        <h2 class="min-w-0 flex-1 truncate text-sm font-semibold">Usage</h2>
        <Show when={!props.remote}>
          <span class="border border-koma-border px-1.5 py-0.5 text-koma-dim">
            Workspace {props.spaceId}
          </span>
        </Show>
        <button
          data-slot="button"
          type="button"
          class={button}
          disabled={!!busy() || denied()}
          onClick={() => void act("refresh")}
        >
          Refresh
        </button>
        <button
          data-slot="button"
          type="button"
          class={button}
          aria-label="Close usage panel"
          onClick={() => props.close()}
        >
          Close
        </button>
      </header>

      <p class="text-koma-dim">
        Quotas come from each provider's own login; recorded spend belongs to
        this workspace.
      </p>

      <Show when={error()}>
        <p role="alert" class="border border-destructive p-2 text-destructive">
          {error()}
        </p>
      </Show>

      <Show when={denied()}>
        <section
          role="alert"
          data-state="denied"
          class="flex flex-col gap-1 border border-koma-border p-2"
        >
          <strong>Access denied</strong>
          <p>
            Reading workspace usage and account quotas is denied by default.
            Nothing is read until permission is granted on the host desktop.
          </p>
        </section>
      </Show>

      <Show
        when={snapshot()}
        keyed
        fallback={
          <Show when={!denied()}>
            <p class="text-koma-dim">
              {busy() === "read" ? "Loading usage…" : "No usage data."}
            </p>
          </Show>
        }
      >
        {(snap) => (
          <>
            <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-koma-dim">
              <span>Updated {formatDateTime(snap.updatedAt)}</span>
              <Show when={snap.partial}>
                <span class="border border-koma-border px-1.5 py-0.5">
                  Partial data
                </span>
              </Show>
            </div>

            <section
              aria-label="CLI clients"
              class="flex flex-col gap-2 border-t border-koma-border pt-2"
            >
              <Show
                when={snap.clients.length > 0}
                fallback={<p class="text-koma-dim">No CLI clients detected.</p>}
              >
                <For each={snap.clients}>
                  {(client) => (
                    <div class="flex min-w-0 flex-col gap-2 border border-koma-border p-2">
                      <div class="flex min-w-0 items-center gap-x-2 whitespace-nowrap">
                        <strong class="min-w-0 flex-1 truncate">
                          {providerName(client.provider)}
                        </strong>
                        <Show
                          when={client.installed}
                          fallback={<span class="shrink-0">Not installed</span>}
                        >
                          <span class="min-w-0 truncate">
                            {client.version ??
                              (client.inventoryPending
                                ? "Reading version…"
                                : "Version unavailable")}
                          </span>
                          <Show
                            when={authLabel(
                              client.auth,
                              client.quotas.length > 0,
                            )}
                          >
                            <span class="min-w-0 truncate">
                              {authLabel(client.auth, client.quotas.length > 0)}
                            </span>
                          </Show>
                        </Show>
                      </div>
                      <Show when={client.installed}>
                        <For each={client.quotas}>
                          {(quota) => {
                            const used = Math.min(
                              100,
                              Math.max(
                                0,
                                Number.isFinite(quota.usedPercent)
                                  ? quota.usedPercent
                                  : 0,
                              ),
                            );
                            return (
                              <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                                <span class="min-w-0 max-w-full truncate">
                                  {windowLabel(quota)}
                                </span>
                                <div
                                  class="h-1.5 min-w-16 flex-1 basis-16 bg-koma-border"
                                  role="presentation"
                                >
                                  <div
                                    class="h-full bg-koma-accent"
                                    style={{ width: `${used}%` }}
                                  />
                                </div>
                                <span class="shrink-0 tabular-nums">
                                  {formatPercent(used)}% used
                                </span>
                                <span class="min-w-0 truncate text-koma-dim">
                                  {quotaReset(quota)}
                                </span>
                              </div>
                            );
                          }}
                        </For>
                        <Show when={client.quotas.length > 0}>
                          <span class="text-koma-dim">
                            as of {formatDateTime(quotaAsOf(client.quotas))}
                          </span>
                        </Show>
                        <Show when={client.quotaNote?.trim()}>
                          <span class="text-koma-dim">{client.quotaNote}</span>
                        </Show>
                        <Show
                          when={
                            client.quotaPending && client.quotas.length === 0
                          }
                        >
                          <span class="text-koma-dim">Reading quota…</span>
                        </Show>
                        <Show
                          when={
                            !client.quotaPending &&
                            !client.quotaNote?.trim() &&
                            client.quotas.length === 0
                          }
                        >
                          <span class="text-koma-dim">
                            {quotaSentence(client)}
                          </span>
                        </Show>
                      </Show>
                    </div>
                  )}
                </For>
              </Show>
            </section>

            <section
              aria-label="Filters"
              class="flex flex-col gap-2 border-t border-koma-border pt-2"
            >
              <div
                class="flex flex-wrap items-center gap-1"
                role="group"
                aria-label="Date range"
              >
                <For
                  each={
                    [
                      ["day", "Day"],
                      ["week", "Week"],
                      ["month", "Month"],
                      ["custom", "Custom"],
                    ] as const
                  }
                >
                  {([value, label]) => (
                    <button
                      data-slot="button"
                      type="button"
                      class={`${button} ${range() === value ? "bg-koma-active" : ""}`}
                      aria-pressed={range() === value ? "true" : "false"}
                      onClick={() => setRange(value)}
                    >
                      {label}
                    </button>
                  )}
                </For>
                <span class="text-koma-dim">Local time</span>
              </div>
              <Show when={range() === "custom"}>
                <div class="flex flex-wrap items-center gap-2">
                  <label class="flex items-center gap-1">
                    From
                    <input
                      type="date"
                      aria-label="From date"
                      class={field}
                      value={customFrom()}
                      onChange={(e) => setCustomFrom(e.currentTarget.value)}
                    />
                  </label>
                  <label class="flex items-center gap-1">
                    To
                    <input
                      type="date"
                      aria-label="To date"
                      class={field}
                      value={customTo()}
                      onChange={(e) => setCustomTo(e.currentTarget.value)}
                    />
                  </label>
                </div>
              </Show>
              <div class="flex flex-wrap gap-2">
                <select
                  aria-label="Provider"
                  class={`${field} flex-1 basis-32`}
                  value={provider()}
                  onChange={(e) => setProvider(e.currentTarget.value)}
                >
                  <option value="">All providers</option>
                  <For each={options().providers}>
                    {(value) => <option value={value}>{value}</option>}
                  </For>
                </select>
                <select
                  aria-label="Model"
                  class={`${field} flex-1 basis-32`}
                  value={model()}
                  onChange={(e) => setModel(e.currentTarget.value)}
                >
                  <option value="">All models</option>
                  <For each={options().models}>
                    {(value) => <option value={value}>{value}</option>}
                  </For>
                </select>
                <select
                  aria-label="Session"
                  class={`${field} flex-1 basis-32`}
                  value={session()}
                  onChange={(e) => setSession(e.currentTarget.value)}
                >
                  <option value="">All sessions</option>
                  <For each={options().sessions}>
                    {(value) => <option value={value}>{value}</option>}
                  </For>
                </select>
                <select
                  aria-label="Worker"
                  class={`${field} flex-1 basis-32`}
                  value={worker()}
                  onChange={(e) => setWorker(e.currentTarget.value)}
                >
                  <option value="">All workers</option>
                  <For each={options().workers}>
                    {(value) => <option value={value}>{value}</option>}
                  </For>
                </select>
              </div>
            </section>

            <section
              aria-label="Recorded spend"
              class="flex flex-col gap-2 border-t border-koma-border pt-2"
            >
              <div class="flex flex-wrap items-center gap-2">
                <strong class="flex-1">Recorded spend</strong>
                <span class="text-koma-dim">{filtered().length} records</span>
              </div>
              <Show
                when={filtered().length > 0}
                fallback={<p class="text-koma-dim">No usage in this range.</p>}
              >
                <p class="flex flex-wrap gap-x-3 gap-y-0.5 tabular-nums">
                  <span>In: {formatCount(totals().input)}</span>
                  <span>Out: {formatCount(totals().output)}</span>
                  <span>Cache read: {formatCount(totals().cacheRead)}</span>
                  <span>Cache write: {formatCount(totals().cacheWrite)}</span>
                  <span>{totals().cost}</span>
                  <Show when={totals().estimatedCost}>
                    <span>{totals().estimatedCost}</span>
                  </Show>
                </p>
                <ul aria-label="Usage records" class="flex flex-col gap-1">
                  <For each={filtered()}>
                    {(row) => (
                      <li class="flex flex-col gap-0.5 border border-koma-border p-2">
                        <div class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                          <strong class="truncate">{row.provider}</strong>
                          <span class="min-w-0 flex-1 truncate">
                            {row.model}
                          </span>
                          <span class="tabular-nums">
                            Cost {formatCost(row.costMicros)}
                          </span>
                          <Show when={row.costMicros == null}>
                            <span class="tabular-nums">
                              {estimateLabel(row)}
                            </span>
                          </Show>
                        </div>
                        <div class="flex flex-wrap gap-x-2 gap-y-0.5 text-koma-dim">
                          <span>Session: {row.session}</span>
                          <span>Worker: {row.worker ?? "Unassigned"}</span>
                          <span>{formatDateTime(row.at)}</span>
                        </div>
                        <div class="flex flex-wrap gap-x-3 gap-y-0.5 tabular-nums">
                          <span>In: {formatCount(row.input)}</span>
                          <span>Out: {formatCount(row.output)}</span>
                          <span>Cache read: {formatCount(row.cacheRead)}</span>
                          <span>
                            Cache write: {formatCount(row.cacheWrite)}
                          </span>
                        </div>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
              <div class="flex flex-wrap items-center gap-2 border-t border-koma-border pt-2">
                <Show
                  when={canCollect()}
                  fallback={
                    <span class="text-koma-dim">
                      Changing recording needs full access.
                    </span>
                  }
                >
                  <Show when={!confirmClear()}>
                    <button
                      data-slot="button"
                      type="button"
                      class={button}
                      disabled={!!busy()}
                      onClick={() =>
                        void act(snap.enabled ? "disable" : "enable")
                      }
                    >
                      {snap.enabled ? "Stop recording" : "Start recording"}
                    </button>
                    <button
                      data-slot="button"
                      type="button"
                      class={button}
                      disabled={!!busy()}
                      onClick={() => setConfirmClear(true)}
                    >
                      Clear history
                    </button>
                  </Show>
                </Show>
              </div>
              <Show when={confirmClear() && canCollect()}>
                <div
                  role="group"
                  aria-label="Confirm clear history"
                  class="flex flex-col gap-2 border border-koma-border p-2"
                >
                  <span>
                    Clear all local usage history for this workspace? This
                    cannot be undone.
                  </span>
                  <div class="flex flex-wrap gap-2">
                    <button
                      data-slot="button"
                      type="button"
                      class={button}
                      disabled={!!busy()}
                      onClick={() => void act("clear")}
                    >
                      Confirm clear
                    </button>
                    <button
                      data-slot="button"
                      type="button"
                      class={button}
                      onClick={() => setConfirmClear(false)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              </Show>
            </section>
          </>
        )}
      </Show>
    </aside>
  );
}
