/**
 * The terminals /app/ keeps drawn while they are hidden, and the queue that
 * draws the others ahead of their first visit: one at a time, only while the
 * shown terminals have their content and the page is idle.
 */

/** Browsers allow about 16 WebGL contexts; shown panes need some of them. */
export const MAX_HIDDEN = 6;
/** A host that does not answer must not hold a stream open. */
const WARM_MS = 5000;

/** Closes one kept hidden pane each, the first to go in front. */
const hiddenPanes: Array<() => void> = [];

/** `warmed`: never visited, so it goes before every visited pane. */
export function keepHidden(evict: () => void, warmed: boolean): () => void {
  if (warmed) hiddenPanes.unshift(evict);
  else hiddenPanes.push(evict);
  if (hiddenPanes.length > MAX_HIDDEN) hiddenPanes.shift()?.();
  return () => {
    const at = hiddenPanes.indexOf(evict);
    if (at >= 0) hiddenPanes.splice(at, 1);
    update();
  };
}

export type WarmPane = {
  /** Lowest first. */
  rank: () => number;
  /** Warms only while fewer hidden panes than this are kept. */
  limit: () => number;
  start: () => void;
  /** Ends an unfinished warm-up; it may start again later. */
  stop: () => void;
  /** The host did not answer in time; it does not start again. */
  giveUp: () => void;
};
const waiting = new Set<WarmPane>();
const shownPanes = new Set<{ drawn: boolean }>();
let current: WarmPane | null = null;
let timeout: ReturnType<typeof setTimeout> | undefined;
let cancelIdle: (() => void) | null = null;

function whenIdle(run: () => void): () => void {
  // Safari has no idle callback.
  if (typeof requestIdleCallback !== "function") {
    const timer = setTimeout(run, 200);
    return () => clearTimeout(timer);
  }
  const id = requestIdleCallback(run);
  return () => cancelIdleCallback(id);
}

function next(): WarmPane | undefined {
  if (current || document.visibilityState === "hidden") return;
  if (!shownPanes.size || [...shownPanes].some((pane) => !pane.drawn)) return;
  return [...waiting]
    .filter((pane) => hiddenPanes.length < pane.limit())
    .sort((a, b) => a.rank() - b.rank())[0];
}

function update() {
  cancelIdle?.();
  cancelIdle = null;
  if (!next()) return;
  cancelIdle = whenIdle(() => {
    cancelIdle = null;
    const pane = next();
    if (!pane) return;
    current = pane;
    timeout = setTimeout(pane.giveUp, WARM_MS);
    pane.start();
  });
}

/** It stays in the queue. */
function stop() {
  const pane = current;
  clearTimeout(timeout);
  current = null;
  pane?.stop();
}

/** The pane is drawn or given up: the next one may start. */
export function finishWarm(pane: WarmPane | null) {
  if (!pane || current !== pane) return;
  clearTimeout(timeout);
  current = null;
  waiting.delete(pane);
  update();
}

/** Queues a hidden pane that was never drawn. */
export function offerWarm(pane: WarmPane): () => void {
  waiting.add(pane);
  update();
  return () => {
    if (current === pane) stop();
    waiting.delete(pane);
    update();
  };
}

/** A pane on screen. Every change of these stops a warm-up at once. */
export function showPane() {
  const pane = { drawn: false };
  const onVisibility = () => {
    if (document.visibilityState === "hidden") stop();
    update();
  };
  shownPanes.add(pane);
  document.addEventListener("visibilitychange", onVisibility);
  stop();
  update();
  return {
    drawn(value: boolean) {
      pane.drawn = value;
      update();
    },
    gone() {
      document.removeEventListener("visibilitychange", onVisibility);
      shownPanes.delete(pane);
      stop();
      update();
    },
  };
}
