/**
 * Getting a page back after its app session is gone: `terax-remote`
 * restarted, or the session expired while the laptop slept.
 *
 * The page can't just reconnect. Its session id is dead, so the callbacks
 * stream gets a 404, and the browser closes an EventSource for good on any
 * non-2xx answer: the "Reconnecting" banner would stay forever, and every
 * Retry would send the dead id again. The only way back is a new session,
 * and that means a reload, because callback ids restart on a new page (see
 * bootstrap in main.ts). So: wait until the server answers again, then
 * reload once.
 */

const PROBE_URL = "/api/me";
const FIRST_DELAY_MS = 1000;
const MAX_DELAY_MS = 10_000;

/** A refused command or stream whose session no longer exists. */
export function isSessionLost(status: number, body: string): boolean {
  return status === 404 && /session not found/i.test(body);
}

export function createSessionRecovery(deps: {
  fetchFn?: (url: string, init?: RequestInit) => Promise<Response>;
  reload?: () => void;
  sleep?: (ms: number) => Promise<void>;
}) {
  const fetchFn =
    deps.fetchFn ?? ((url, init) => globalThis.fetch(url, init));
  const reload = deps.reload ?? (() => window.location.reload());
  const sleep =
    deps.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let running: Promise<void> | null = null;
  let stopped = false;

  async function run(): Promise<void> {
    let delay = FIRST_DELAY_MS;
    while (!stopped) {
      try {
        // Any HTTP answer means the server is back. A 401 too: the reload
        // then shows the pairing page instead of a dead app.
        await fetchFn(PROBE_URL, {
          cache: "no-store",
          headers: { "X-Terax-Remote": "1" },
        });
        if (!stopped) reload();
        return;
      } catch {
        await sleep(delay);
        delay = Math.min(delay * 2, MAX_DELAY_MS);
      }
    }
  }

  return {
    /** Starts recovering; later calls join the one already running. */
    recover(): Promise<void> {
      if (stopped) return Promise.resolve();
      running ??= run();
      return running;
    },
    /** Never recover: another tab of this device took the session. */
    stop(): void {
      stopped = true;
    },
  };
}
