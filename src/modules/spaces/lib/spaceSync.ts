/**
 * Keeps the process's spaces store and this window's tabs in step.
 *
 * The window changes its tabs at once; this sends the ops that make the
 * store agree (one at a time, each against the version the last reply
 * returned), and lays every change the store reports onto the window. The
 * store is the only writer of `terax-spaces.json`; nothing here writes a
 * whole layout. Pure planning and projection live in `projection.ts`.
 */

import { isRemoteRuntime } from "@/lib/remoteRuntime";
import type { Tab } from "@/modules/tabs/lib/useTabs";
import { subscribePtyChanges } from "@/modules/terminal/lib/ptyChanges";
import { getPtyInstanceId } from "@/modules/terminal/lib/ptyInstance";
import { ptyIdForLeaf } from "@/modules/terminal/lib/terminalSessionApi";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef } from "react";
import {
  SPACE_CHANGED_EVENT,
  type SpacesChangedPayload,
} from "./crossWindowSync";
import {
  type PlannedOp,
  type Projected,
  planNextOp,
  projectStoreChange,
  type StoredState,
  type StoredTab,
} from "./projection";
import { isMovableToWindow, serializeTabForStore } from "./serialize";
import { useSpaces } from "./useSpaces";

type Applied = { rev: number; tabId: number | null; state: unknown };
type Mirror = { state: StoredState; rev: number };

const EMPTY: StoredState = { tabs: [], activeTabIndex: 0 };
/** A plan that never settles is a bug; stop rather than spin. */
const MAX_OPS_PER_RUN = 256;

function toStored(raw: unknown): StoredState {
  const state = (raw ?? {}) as { tabs?: unknown; activeTabIndex?: unknown };
  const tabs = Array.isArray(state.tabs)
    ? (state.tabs.filter(
        (t) =>
          t &&
          typeof t === "object" &&
          typeof (t as { id?: unknown }).id === "number",
      ) as StoredTab[])
    : [];
  const activeTabIndex =
    typeof state.activeTabIndex === "number" ? state.activeTabIndex : 0;
  return { tabs, activeTabIndex };
}

function errorKind(e: unknown): "conflict" | "refused" | null {
  const kind = (e as { error?: unknown } | null)?.error;
  return kind === "conflict" || kind === "refused" ? kind : null;
}

function opTabId(planned: PlannedOp): number | null {
  const op = planned.op;
  if (op.op === "open") return typeof op.tab.id === "number" ? op.tab.id : null;
  return op.tab_id;
}

export type SpaceSyncDeps = {
  windowLabel: string;
  getTabs: () => Tab[];
  getActiveId: () => number;
  allocId: () => number;
  applyProjection: (projected: Projected) => void;
  /** A space this window now shows: render its stored tabs. */
  showSpace: (spaceId: string, state: StoredState) => void;
  /** A space another window shows now: drop it here, its shells running. */
  releaseSpace: (spaceId: string) => void;
};

export class SpaceSync {
  private mirror = new Map<string, Mirror>();
  private skip = new Set<number>();
  private ptyInstance: string | null = null;
  private started = false;
  private running = false;
  private again = false;
  private stopped = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** An op the link lost is sent again by this, not only on the next change. */
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private linkFailures = 0;
  private waiters: Array<() => void> = [];
  /** Spaces this window shows; the rest of the store is other views'. */
  private shown = new Set<string>();
  /** Tabs to move into a space another window shows, sent before any plan. */
  private moves: PlannedOp[] = [];

  constructor(private deps: SpaceSyncDeps) {}

  async start(): Promise<void> {
    this.ptyInstance = await getPtyInstanceId().catch(() => null);
    await this.reload(false);
    // Boot rendered the spaces it found; one taken since (a new page taking
    // main's spaces) has no tab here yet and is rendered by the first follow.
    const tabs = this.deps.getTabs();
    this.shown = new Set(
      [...this.hosted()].filter((id) =>
        tabs.some((t) => t.spaceId === id && isMovableToWindow(t)),
      ),
    );
    this.started = true;
    this.schedule();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.flushWaiters();
  }

  /** Coalesces the changes of one tick into one run. */
  schedule(): void {
    if (!this.started || this.stopped || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run();
    }, 0);
  }

  /** Resolves once everything the window shows has reached the store. */
  settled(): Promise<void> {
    if (
      !this.started ||
      (!this.running &&
        !this.timer &&
        this.moves.length === 0 &&
        !this.plan() &&
        !this.viewChanged())
    ) {
      return Promise.resolve();
    }
    this.schedule();
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  /**
   * Moves a tab into a space another window shows. Only the store changes:
   * the tab leaves here as a move and that window views its shell.
   */
  moveTab(tabId: number, toSpace: string): Promise<void> {
    const from = this.storeSpaceOf(tabId);
    if (!from || !this.started) return Promise.resolve();
    this.moves.push({
      spaceId: from,
      op: { op: "moveToSpace", tab_id: tabId, to_space: toSpace },
    });
    return this.settled();
  }

  /**
   * Closes a tab in the store although the window keeps it on screen: a
   * window that is about to close (its last shell exited) cannot drop its
   * last tab, so the plan would never send this close.
   */
  closeTab(tabId: number): Promise<void> {
    const from = this.storeSpaceOf(tabId);
    if (!from || !this.started) return Promise.resolve();
    this.moves.push({ spaceId: from, op: { op: "close", tab_id: tabId } });
    return this.settled();
  }

  /** Another view (or this one) wrote; reload only what moved past us. */
  onChanged(payload: SpacesChangedPayload | undefined): void {
    if (!this.started || !payload?.spaceId) return;
    const known = this.mirror.get(payload.spaceId)?.rev ?? 0;
    if (typeof payload.rev === "number" && payload.rev <= known) return;
    void this.reload(true).then(() => this.schedule());
  }

  /**
   * A page whose connection dropped missed events: ask each shown space's
   * version and reload if any moved on, so it never sends a stale base.
   */
  async resync(): Promise<void> {
    if (!this.started) return;
    for (const spaceId of this.hosted()) {
      const rev = await invoke<number>("spaces_rev", { spaceId }).catch(
        () => null,
      );
      if (rev !== null && rev !== (this.mirror.get(spaceId)?.rev ?? 0)) {
        await this.reload(true);
        break;
      }
    }
    this.schedule();
  }

  private hosted(): Set<string> {
    const { spaces } = useSpaces.getState();
    return new Set(
      spaces
        .filter((s) => (s.view ?? "main") === this.deps.windowLabel)
        .map((s) => s.id),
    );
  }

  private viewChanged(): boolean {
    const hosted = this.hosted();
    return (
      hosted.size !== this.shown.size ||
      [...hosted].some((id) => !this.shown.has(id))
    );
  }

  /**
   * Follows the registry's `view`: a space moved here is rendered from the
   * store (its panes view their running shells), one moved away is dropped
   * without closing anything. Nothing travels between windows.
   */
  private async follow(): Promise<void> {
    const hosted = this.hosted();
    for (const spaceId of [...this.shown]) {
      if (hosted.has(spaceId)) continue;
      this.shown.delete(spaceId);
      this.deps.releaseSpace(spaceId);
    }
    const arriving = [...hosted].filter((id) => !this.shown.has(id));
    if (arriving.length === 0) return;
    await this.reload(false);
    const tabs = this.deps.getTabs();
    for (const spaceId of arriving) {
      if (!this.hosted().has(spaceId)) continue;
      this.shown.add(spaceId);
      // Leftovers a cancelled close kept here (private shells, unsaved
      // editors) are not the space: it is still to be shown from the store.
      if (tabs.some((t) => t.spaceId === spaceId && isMovableToWindow(t)))
        continue;
      const stored = this.mirror.get(spaceId)?.state;
      if (stored && stored.tabs.length > 0)
        this.deps.showSpace(spaceId, stored);
    }
  }

  private storeSpaceOf(tabId: number): string | null {
    for (const [spaceId, m] of this.mirror) {
      if (m.state.tabs.some((t) => t.id === tabId)) return spaceId;
    }
    return null;
  }

  private plan(): PlannedOp | null {
    const hosted = this.hosted();
    const tabs = this.deps.getTabs();
    const activeId = this.deps.getActiveId();
    const pty = this.ptyInstance
      ? { ptyIdForLeaf, ptyInstance: this.ptyInstance }
      : undefined;
    const groups = new Map<string, StoredTab[]>();
    for (const tab of tabs) {
      if (!hosted.has(tab.spaceId) || !this.shown.has(tab.spaceId)) continue;
      const list = groups.get(tab.spaceId) ?? [];
      list.push(serializeTabForStore(tab, pty) as StoredTab);
      groups.set(tab.spaceId, list);
    }
    // A space this window shows no tab of is between windows (a move in
    // flight): its stored tabs are the other window's to change.
    for (const [spaceId, local] of groups) {
      const localElsewhere = new Set<number>();
      for (const [other, list] of groups) {
        if (other !== spaceId) for (const t of list) localElsewhere.add(t.id);
      }
      const next = planNextOp({
        spaceId,
        base: this.mirror.get(spaceId)?.state ?? EMPTY,
        local,
        activeTabId: local.some((t) => t.id === activeId) ? activeId : null,
        localElsewhere,
        skip: this.skip,
        storeSpaceOf: (id) => this.storeSpaceOf(id),
      });
      if (next) return next;
    }
    return null;
  }

  private async run(): Promise<void> {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    try {
      // Read at start; a page that booted while its link was down has none,
      // and without it no pane's shell would ever be written to the store.
      if (this.ptyInstance === null)
        this.ptyInstance = await getPtyInstanceId().catch(() => null);
      let budget = MAX_OPS_PER_RUN;
      for (;;) {
        this.again = false;
        if (!this.stopped && this.viewChanged()) await this.follow();
        const next = this.stopped ? null : (this.moves.shift() ?? this.plan());
        if (!next) break;
        if (budget-- <= 0) {
          console.warn(
            "[terax] spaces sync did not settle; stopping this run",
            next,
          );
          break;
        }
        if (!(await this.send(next))) break;
      }
    } finally {
      this.running = false;
      if (this.again) this.schedule();
      else this.flushWaiters();
    }
  }

  private retryLater(): void {
    if (this.stopped || this.retryTimer) return;
    const delay = Math.min(30_000, 1000 * 2 ** this.linkFailures);
    this.linkFailures += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.schedule();
    }, delay);
  }

  private flushWaiters(): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const resolve of waiters) resolve();
  }

  /** Sends one op; false stops the run (the store or the link is unreachable). */
  private async send(planned: PlannedOp): Promise<boolean> {
    const { spaceId, op } = planned;
    const before = this.mirror.get(spaceId) ?? { state: EMPTY, rev: 0 };
    try {
      const applied = await invoke<Applied>("spaces_apply", {
        spaceId,
        baseRev: before.rev,
        op,
      });
      if (op.op === "moveToSpace") {
        // A move wrote the target space too, at a version this reply does not
        // carry: take both, so the source drops the tab as a move (its shell
        // stays for whoever shows the target).
        await this.reload(true);
        return true;
      }
      const after = toStored(applied.state);
      this.mirror.set(spaceId, { state: after, rev: applied.rev });
      if (op.op === "open" && applied.tabId !== op.tab.id) {
        // The id was taken after all; leave the window's tab out of the sync
        // rather than open it again and again. The stored copy gets closed.
        console.warn(
          "[terax] the store gave an opened tab another id",
          op,
          applied.tabId,
        );
        if (typeof op.tab.id === "number") this.skip.add(op.tab.id);
      }
      this.project(spaceId, before.state, after);
      this.linkFailures = 0;
      return true;
    } catch (e) {
      const kind = errorKind(e);
      if (kind === "conflict") {
        // Another view wrote first: take its version and plan again. The
        // window's own edit is still on screen, so the next plan re-sends it
        // against the fresh state unless the other write undid its target.
        await this.reload(true);
        return true;
      }
      if (kind === "refused") {
        const reason = String((e as { reason?: unknown }).reason ?? "");
        // A space the registry has not saved yet (just created here): the
        // save's own `spaces:changed` brings the next attempt.
        if (reason.startsWith("no such space")) return false;
        const tabId = opTabId(planned);
        console.warn("[terax] the spaces store refused", op, e);
        if (tabId !== null) this.skip.add(tabId);
        return tabId !== null;
      }
      // The link dropped (a browser page's socket): nothing else may change
      // afterwards, and a pane's shell (`setLeaf`) would never reach the store.
      console.warn("[terax] spaces sync failed; trying again shortly", e);
      this.retryLater();
      return false;
    }
  }

  private project(
    spaceId: string,
    before: StoredState,
    after: StoredState,
  ): void {
    if (!this.hosted().has(spaceId)) return;
    const tabs = this.deps.getTabs();
    if (!tabs.some((t) => t.spaceId === spaceId)) return;
    const projected = projectStoreChange({
      tabs,
      spaceId,
      before,
      after,
      allocId: this.deps.allocId,
      storeHas: (id) => this.storeSpaceOf(id) !== null,
      activeId: this.deps.getActiveId(),
    });
    if (projected) this.deps.applyProjection(projected);
  }

  private async reload(project: boolean): Promise<void> {
    const raw = await invoke<{
      states?: Record<string, unknown>;
      revs?: Record<string, number>;
    }>("spaces_load");
    const states = raw.states ?? {};
    const revs = raw.revs ?? {};
    const previous = new Map(this.mirror);
    this.mirror.clear();
    for (const [spaceId, state] of Object.entries(states)) {
      this.mirror.set(spaceId, {
        state: toStored(state),
        rev: revs[spaceId] ?? 0,
      });
    }
    for (const [spaceId, rev] of Object.entries(revs)) {
      if (!this.mirror.has(spaceId))
        this.mirror.set(spaceId, { state: EMPTY, rev });
    }
    if (!project) return;
    for (const [spaceId, now] of this.mirror) {
      const was = previous.get(spaceId);
      if (
        !was ||
        JSON.stringify(was.state.tabs) === JSON.stringify(now.state.tabs)
      )
        continue;
      this.project(spaceId, was.state, now.state);
    }
    for (const [spaceId, was] of previous) {
      if (!this.mirror.has(spaceId)) this.project(spaceId, was.state, EMPTY);
    }
  }
}

/**
 * Runs a {@link SpaceSync} for the window once its tabs are restored. The
 * returned `settled` resolves when the store holds everything shown here.
 */
export function useSpaceSync(params: {
  enabled: boolean;
  windowLabel: string;
  tabs: Tab[];
  activeId: number;
  allocId: () => number;
  applyProjection: (projected: Projected) => void;
  showSpace: (spaceId: string, state: StoredState) => void;
  releaseSpace: (spaceId: string) => void;
}): {
  settled: () => Promise<void>;
  moveTab: (tabId: number, toSpace: string) => Promise<void>;
  closeTab: (tabId: number) => Promise<void>;
} {
  const latest = useRef(params);
  latest.current = params;
  const sync = useRef<SpaceSync | null>(null);

  useEffect(() => {
    if (!params.enabled) return;
    const instance = new SpaceSync({
      windowLabel: params.windowLabel,
      getTabs: () => latest.current.tabs,
      getActiveId: () => latest.current.activeId,
      allocId: () => latest.current.allocId(),
      applyProjection: (p) => latest.current.applyProjection(p),
      showSpace: (id, state) => latest.current.showSpace(id, state),
      releaseSpace: (id) => latest.current.releaseSpace(id),
    });
    sync.current = instance;
    let disposed = false;
    const unlisten: Array<() => void> = [];
    void instance.start().catch((e) => {
      console.error("[terax] spaces sync could not start:", e);
    });
    void listen<SpacesChangedPayload>(SPACE_CHANGED_EVENT, (event) =>
      instance.onChanged(event.payload),
    ).then((off) => {
      if (disposed) off();
      else unlisten.push(off);
    });
    unlisten.push(subscribePtyChanges(() => instance.schedule()));
    // A move changes only the registry's `view`.
    unlisten.push(
      useSpaces.subscribe((state, previous) => {
        if (state.spaces !== previous.spaces) instance.schedule();
      }),
    );
    // A browser page that lost its link missed events; check on return.
    if (isRemoteRuntime()) {
      const onBack = () => {
        if (document.visibilityState !== "hidden") void instance.resync();
      };
      window.addEventListener("online", onBack);
      document.addEventListener("visibilitychange", onBack);
      unlisten.push(() => {
        window.removeEventListener("online", onBack);
        document.removeEventListener("visibilitychange", onBack);
      });
    }
    return () => {
      disposed = true;
      instance.stop();
      sync.current = null;
      for (const off of unlisten) off();
    };
  }, [params.enabled, params.windowLabel]);

  // Every change to the window's tabs or its active tab is a reason to plan.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the change itself is the trigger; the sync reads the latest tabs through its ref.
  useEffect(() => {
    sync.current?.schedule();
  }, [params.tabs, params.activeId]);

  const settled = useCallback(
    () => sync.current?.settled() ?? Promise.resolve(),
    [],
  );
  const moveTab = useCallback(
    (tabId: number, toSpace: string) =>
      sync.current?.moveTab(tabId, toSpace) ?? Promise.resolve(),
    [],
  );
  const closeTab = useCallback(
    (tabId: number) => sync.current?.closeTab(tabId) ?? Promise.resolve(),
    [],
  );
  return { settled, moveTab, closeTab };
}
