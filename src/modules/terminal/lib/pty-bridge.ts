import {
  clearAgentActivity,
  ensureAgentActivityListener,
} from "@/modules/terminal/lib/agentActivity";
import {
  type PtyStreamTransport,
  PtyOutputHub,
} from "@/modules/terminal/lib/PtyOutputHub";
import {
  PtyOutputReceiver,
  type PtyOutputStatus,
} from "@/modules/terminal/lib/PtyOutputReceiver";
import { usePtyActivityStore } from "@/modules/terminal/lib/ptyActivity";
import {
  bindLeafPty,
  leafPresentationClass,
  ptyPresentationDiagnostics,
  unbindLeafPty,
} from "@/modules/terminal/lib/ptyPresentation";
import { tokenBytes } from "@/modules/terminal/lib/ptyWire";
import type { TerminalGpuTheme } from "@/modules/terminal/ghostty/gpu/terminalVisuals";
import {
  applyReplayEvents,
  type PtyReplayPayload,
} from "@/modules/terminal/lib/ptyHandoff";
import { currentWorkspaceEnv } from "@/modules/workspace";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { toast } from "sonner";
import { whenServerReady } from "@/modules/remote/connections";
import { isRemoteRuntime } from "@/lib/remoteRuntime";

const textEncoder = new TextEncoder();
const receivers = new Map<number, PtyOutputReceiver>();

/**
 * The webview side of the `terax-pty` scheme. Requests are plain `fetch`es to
 * a custom protocol (the same mechanism Tauri's own IPC uses), so no per-chunk
 * channel eval or per-acknowledgement invoke is needed.
 */
/**
 * The desktop's scheme needs no credentials. In a browser over the web remote
 * the same request goes to `/scheme/terax-pty/…` on the listener, which knows
 * the device only by its cookie, so the cookie must go with it.
 */
export function ptyFetchCredentials(remote: boolean): RequestCredentials {
  return remote ? "same-origin" : "omit";
}

/** Native's answers for a lease that moved on or a terminal that is gone (`pty/mod.rs`). */
function isLeaseRefusal(error: unknown): boolean {
  const message = String(error);
  return message.includes("not the active attachment") || message === "no session";
}

function tauriTransport(): PtyStreamTransport {
  const request = (
    path: string,
    body: Uint8Array<ArrayBuffer>,
    signal?: AbortSignal,
  ) =>
    fetch(convertFileSrc(path, "terax-pty"), {
      method: "POST",
      body,
      signal,
      cache: "no-store",
      credentials: ptyFetchCredentials(isRemoteRuntime()),
      referrerPolicy: "no-referrer",
    });
  return {
    open: async () => tokenBytes(await invoke<string>("pty_stream_open")),
    poll: async (body, signal) => {
      const response = await request("poll", body, signal);
      return {
        status: response.status,
        body: new Uint8Array(await response.arrayBuffer()),
      };
    },
    ack: async (body) => {
      const response = await request("ack", body);
      await response.arrayBuffer();
      return { status: response.status, body: new Uint8Array(0) };
    },
  };
}

let hub: PtyOutputHub | null = null;

function outputHub(): PtyOutputHub {
  hub ??= new PtyOutputHub(tauriTransport());
  return hub;
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    hub?.dispose();
    hub = null;
  });
}

export function ptyTransportDiagnostics() {
  return {
    hub: hub?.diagnostics() ?? null,
    presentation: ptyPresentationDiagnostics(),
    receivers: [...receivers].map(([id, receiver]) => ({
      id,
      ...receiver.diagnostics(),
    })),
  };
}

/**
 * The exit code of a server's terminal whose connection ended (no process
 * exits with it; `CONNECTION_ENDED_EXIT` in `pty/remote.rs`). The pane stays,
 * offering a new terminal, instead of closing as after a shell's own exit.
 */
export const PTY_EXIT_CONNECTION_ENDED = -1001;

/** What a pane does when its terminal exits with `code`. */
export function afterPtyExit(code: number): "close" | "offer-new-terminal" {
  return code === PTY_EXIT_CONNECTION_ENDED ? "offer-new-terminal" : "close";
}

export type PtyHandlers = {
  onData: (bytes: Uint8Array) => void | Promise<void>;
  onExit?: (code: number) => void;
  onOutputStatus?: (status: PtyOutputStatus) => void;
};

/** What native answers `OSC 4/10/11/12` and `CSI ? 996 n` queries from. */
export type PtyColors = Pick<
  TerminalGpuTheme,
  "foreground" | "background" | "cursor" | "palette"
>;

export type PtySession = {
  id: number;
  write: (data: string | Uint8Array) => Promise<void>;
  resize: (cols: number, rows: number) => Promise<void>;
  setColors: (colors: PtyColors) => Promise<void>;
  close: () => Promise<void>;
  /**
   * Stops polling and drops every webview-side handler, leaving the native PTY
   * alive for another window to take over. Backend detach is issued once by the
   * cross-window transaction, never here.
   */
  releaseView: () => void;
  identity: () => { id: number; token: string; epoch: string };
  /**
   * After output delivery failed: native holds this terminal's output, returns
   * its retained history and rebases the stream after it, so the view can be
   * rebuilt without restarting the shell (`pty_resync`).
   */
  resync: () => Promise<PtyReplayPayload>;
};

export type PtyAttachOptions = {
  attach?: { ptyId: number; replay: PtyReplayPayload };
};

export async function openPty(
  cols: number,
  rows: number,
  handlers: PtyHandlers,
  cwd?: string,
  blocks?: boolean,
  shell?: string,
  paneId?: number,
  colors?: PtyColors,
  opts: PtyAttachOptions = {},
): Promise<PtySession> {
  const stream = outputHub();
  const attached = opts.attach?.replay;
  let id: number | null = null;
  let released = false;
  let notice: string | number | undefined;
  let progress: ((processedBytes: number) => void) | null = null;
  let attachToken: string | null = null;
  let attachEpoch = "0";
  const receiver = new PtyOutputReceiver(
    (bytes) => {
      if (id !== null) usePtyActivityStore.getState().markRunning(id);
      return handlers.onData(bytes);
    },
    (processedBytes) => progress?.(processedBytes),
    (status) => {
      handlers.onOutputStatus?.(status);
      if (status === "running") {
        if (notice !== undefined) toast.dismiss(notice);
        notice = undefined;
      } else if (status === "stalled" || status === "failed") {
        notice = toast.error("Terminal output paused", {
          id: notice,
          duration: Number.POSITIVE_INFINITY,
          description:
            status === "failed"
              ? "The terminal could not process output. Reopen this terminal to recover."
              : "Waiting for the terminal connection. Delivery will resume automatically.",
          action:
            status === "failed"
              ? undefined
              : { label: "Retry", onClick: () => stream.retry() },
        });
      }
    },
  );
  const releaseHandlers = () => {
    if (released) return;
    released = true;
    receiver.dispose();
    if (id !== null) {
      stream.unregister(id);
      receivers.delete(id);
      usePtyActivityStore.getState().clear(id);
      clearAgentActivity(id);
      if (paneId !== undefined) unbindLeafPty(paneId, id);
    }
    if (notice !== undefined) toast.dismiss(notice);
  };

  /** Drops this view's handlers but keeps native sessions for handoff. */
  const releaseView = () => {
    if (id === null) return;
    stream.unregister(id);
    receivers.delete(id);
    usePtyActivityStore.getState().clear(id);
    clearAgentActivity(id);
    if (paneId !== undefined) unbindLeafPty(paneId, id);
    if (notice !== undefined) toast.dismiss(notice);
    notice = undefined;
    receiver.dispose();
  };

  const presentation =
    paneId === undefined ? undefined : leafPresentationClass(paneId);
  try {
    await ensureAgentActivityListener();
    await stream.ensureStream();
    if (attached !== undefined) {
      id = attached.ptyId;
      attachToken = attached.attachToken;
      attachEpoch = attached.leaseEpoch;
    } else {
      const workspace = currentWorkspaceEnv();
      // A server's terminal opened while its space is still connecting (a
      // restored tab, Retry after a drop) starts once the server is back.
      if (workspace.kind === "ssh") await whenServerReady(workspace.host);
      const opened = await invoke<{ id: number; token: string }>("pty_open", {
        cols,
        rows,
        cwd: cwd ?? null,
        workspace,
        blocks: blocks ?? false,
        shell: shell ?? null,
        paneId: paneId ?? null,
        presentation: presentation ?? null,
        colors: colors ?? null,
      });
      id = opened.id;
      attachToken = opened.token;
    }
    if (attached !== undefined)
      // Replay output is applied to the model by the view layer before this
      // bridge starts live delivery. Only replay resizes must reach the native
      // PTY here; echoing output through onData would double the terminal text.
      applyReplayEvents(
        {
          write: () => {},
          resize: (colsValue, rowsValue) =>
            void invoke("pty_resize", {
              id: attached.ptyId,
              cols: colsValue,
              rows: rowsValue,
              token: Number(attachToken),
              epoch: Number(attachEpoch),
            }),
        },
        attached.events,
      );
  } catch (error) {
    releaseHandlers();
    throw error;
  }
  const sessionId = id;
  if (released) {
    clearAgentActivity(sessionId);
  } else {
    receivers.set(sessionId, receiver);
    // Native holds this terminal's output until it is registered here, so no
    // frame can precede this call.
    progress = stream.register(
      sessionId,
      receiver,
      (code) => {
        try {
          handlers.onExit?.(code);
        } finally {
          releaseHandlers();
        }
      },
      { token: attachToken ?? "0", epoch: attachEpoch },
      attached?.streamOffset ?? 0,
    ).progress;
    if (paneId !== undefined && presentation !== undefined)
      bindLeafPty(paneId, sessionId, presentation);
  }
  receiver.start();

  let closed = false;
  // A token and epoch never regain a lease (re-attach and rollback mint new
  // ones and a new bridge), so once native refuses them every later resize
  // would be refused too: a view left behind by a handoff stops asking.
  let leaseGone = false;
  const headers = {
    "x-pty-id": String(sessionId),
    "x-pty-token": attachToken ?? "0",
    "x-pty-epoch": attachEpoch,
  };
  const identity = {
    id: sessionId,
    token: attachToken ?? "0",
    epoch: attachEpoch,
  };

  return {
    id: sessionId,
    // Raw bytes + id header: no JSON round-trip on the per-keystroke path.
    write: (data) =>
      invoke(
        "pty_write",
        typeof data === "string" ? textEncoder.encode(data) : data,
        { headers },
      ),
    resize: (c, r) => {
      if (leaseGone) return Promise.resolve();
      return invoke<void>("pty_resize", {
        id: sessionId,
        cols: c,
        rows: r,
        token: Number(attachToken ?? "0"),
        epoch: Number(attachEpoch),
      }).catch((error: unknown) => {
        if (!isLeaseRefusal(error)) throw error;
        leaseGone = true;
      });
    },
    setColors: (next) =>
      closed
        ? Promise.resolve()
        : invoke("pty_set_colors", { id: sessionId, colors: next }),
    close: async () => {
      if (closed) return;
      closed = true;
      releaseHandlers();
      await invoke("pty_close", { id: sessionId });
    },
    releaseView,
    identity: () => identity,
    resync: () =>
      invoke<PtyReplayPayload>("pty_resync", {
        id: sessionId,
        token: Number(attachToken ?? "0"),
        epoch: Number(attachEpoch),
      }),
  };
}
