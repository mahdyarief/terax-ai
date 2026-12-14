/**
 * The remote API, as a browser sees it: a cookie the server sets.
 * Ported from React src/web/api.ts, extended for the frozen Phase 2 wire:
 * X-Terax-Version on tab mutations, X-Terax-Document on PTY mutations,
 * and a monitor document nonce (?document=…) on snapshot/SSE requests.
 * Nothing here touches Tauri.
 */

export type Grant = {
  input: boolean;
  tabs: boolean;
  /** May open the full app at `/app/`. Absent from older servers. */
  app?: boolean;
};

export type Device = { id: string; name: string; grant: Grant };

export class RemoteError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function failure(response: Response): Promise<RemoteError> {
  const text = await response.text().catch(() => "");
  return new RemoteError(response.status, text.trim() || response.statusText);
}

/** Normalise a wire device: missing grant flags are false. */
export function normalizeDevice(raw: unknown): Device {
  const value = (raw ?? {}) as Partial<Device> & { grant?: Partial<Grant> };
  const grant: Partial<Grant> = value.grant ?? {};
  return {
    id: String(value.id ?? ""),
    name: String(value.name ?? ""),
    grant: {
      input: grant.input === true,
      tabs: grant.tabs === true,
      app: grant.app === true,
    },
  };
}

/** The paired device behind this browser's cookie, or null when there is none. */
export async function fetchDevice(): Promise<Device | null> {
  const response = await fetch("/api/me", { credentials: "same-origin" });
  if (response.status === 401) return null;
  if (!response.ok) throw await failure(response);
  return normalizeDevice(await response.json());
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
  return normalizeDevice(await response.json());
}

/** A fresh 128-bit monitor document nonce, hex. Correlation key only. */
export function newDocumentNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function documentQuery(nonce: string): string {
  return nonce ? `?document=${encodeURIComponent(nonce)}` : "";
}

async function postChecked(
  path: string,
  body: BodyInit,
  extraHeaders: Record<string, string> = {},
): Promise<void> {
  const response = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: { "X-Terax-Remote": "1", ...extraHeaders },
    body,
  });
  if (!response.ok) throw await failure(response);
}

const inputQueues = new Map<number, Promise<void>>();

/**
 * Types raw bytes into a terminal, after any earlier input to it has landed.
 * A paste larger than 64 KiB is split so no single request is refused.
 * FIFO per PTY; interactive (single small) writes chain behind pastes.
 */
export function sendInput(
  ptyId: number,
  bytes: Uint8Array,
  documentNonce = "",
): Promise<void> {
  const send = async () => {
    const limit = 64 * 1024;
    for (let at = 0; at < bytes.length; at += limit) {
      await postChecked(
        `/api/pty/${ptyId}/input`,
        bytes.slice(at, Math.min(at + limit, bytes.length)) as BodyInit,
        documentNonce ? { "X-Terax-Document": documentNonce } : {},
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
  documentNonce = "",
): Promise<void> {
  await postChecked(
    `/api/pty/${ptyId}/resize`,
    JSON.stringify(size),
    documentNonce ? { "X-Terax-Document": documentNonce } : {},
  );
}

export type TabAction =
  | { action: "new"; spaceId: string; mode: "terminal" | "blocks" }
  | { action: "close"; window: string; tabId: number };

/** Tab mutation bound to the last delivered snapshot version. 409 = stale. */
export async function requestTabAction(
  action: TabAction,
  version: number | null,
  documentNonce = "",
): Promise<void> {
  const headers: Record<string, string> = {};
  if (version !== null) headers["X-Terax-Version"] = String(version);
  if (documentNonce) headers["X-Terax-Document"] = documentNonce;
  await postChecked("/api/tabs", JSON.stringify(action), headers);
}
