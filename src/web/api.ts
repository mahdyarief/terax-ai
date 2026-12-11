/**
 * The remote API, as a browser sees it: a cookie the server sets, and three
 * endpoints. Nothing here touches Tauri.
 */

export type Grant = {
  input: boolean;
  tabs: boolean;
  /** May open the full app at `/app/`. Absent from older servers. */
  app?: boolean;
};

export type Device = { id: string; name: string; grant: Grant };

export class RemoteError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function failure(response: Response): Promise<RemoteError> {
  const text = await response.text().catch(() => "");
  return new RemoteError(response.status, text.trim() || response.statusText);
}

/** The paired device behind this browser's cookie, or null when there is none. */
export async function fetchDevice(): Promise<Device | null> {
  const response = await fetch("/api/me", { credentials: "same-origin" });
  if (response.status === 401) return null;
  if (!response.ok) throw await failure(response);
  return (await response.json()) as Device;
}

/** Redeems a one-time pairing code and stores the device cookie. */
export async function pairDevice(
  code: string,
  deviceName: string,
): Promise<Device> {
  const response = await fetch("/api/pair", {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      "X-Terax-Remote": "1",
    },
    body: JSON.stringify({ code, deviceName }),
  });
  if (!response.ok) throw await failure(response);
  return (await response.json()) as Device;
}

async function post(path: string, body: BodyInit): Promise<void> {
  const response = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: { "X-Terax-Remote": "1" },
    body,
  });
  if (!response.ok) throw await failure(response);
}

// Each terminal's writes, chained so text sent before Enter arrives before it.
const inputQueues = new Map<number, Promise<void>>();

/**
 * Types raw bytes into a terminal, after any earlier input to it has landed.
 * A paste larger than 64 KiB is split so no single request is refused.
 */
export function sendInput(ptyId: number, bytes: Uint8Array): Promise<void> {
  const send = async () => {
    const limit = 64 * 1024;
    for (let at = 0; at < bytes.length; at += limit) {
      await post(
        `/api/pty/${ptyId}/input`,
        bytes.slice(at, Math.min(at + limit, bytes.length)),
      );
    }
  };
  const sent = (inputQueues.get(ptyId) ?? Promise.resolve()).then(send, send);
  const settled = sent.catch(() => undefined);
  inputQueues.set(ptyId, settled);
  void settled.then(() => {
    if (inputQueues.get(ptyId) === settled) inputQueues.delete(ptyId);
  });
  return sent;
}

/** Fits a terminal to the monitor's screen. Needs the input grant. */
export async function sendResize(
  ptyId: number,
  size: { cols: number; rows: number },
): Promise<void> {
  await post(`/api/pty/${ptyId}/resize`, JSON.stringify(size));
}

export type TabAction =
  /** The process mints the new tab's id and returns it in the response. */
  | { action: "new"; spaceId: string; mode: "terminal" | "blocks" }
  /**
   * Tab ids are process-wide. `window` is still sent for one release: the
   * server accepts and ignores it.
   */
  | { action: "close"; window: string; tabId: number };

export async function requestTabAction(action: TabAction): Promise<void> {
  await post("/api/tabs", JSON.stringify(action));
}
