import {
  createTauriInternals,
  decodeRelayPayload,
  fetchRetryingRateLimit,
  type RemoteSessionState,
} from "./internals";
import { installSocketTransport } from "../transport/install";
import { createSessionRecovery, watchSchemeFetch } from "./sessionRecovery";

const BANNER_ID = "terax-remote-reconnect-banner";
const SUPERSEDED_ID = "terax-remote-superseded";

let currentSession: RemoteSessionState = { id: "", label: "remote-0" };
let resolveSession!: (s: RemoteSessionState) => void;
const sessionPromise = new Promise<RemoteSessionState>((resolve) => {
  resolveSession = resolve;
});

// The session is gone (a restart of terax-remote, or it expired while the
// laptop slept): wait for the server, then reload into a new one.
// First: the runtime's invoke and the app's streams capture fetch below.
installSocketTransport();
const recovery = createSessionRecovery({});
function recoverSession(): void {
  setReconnectBanner(true);
  void recovery.recover();
}
// The terminal's output poll and other scheme requests use fetch directly.
globalThis.fetch = watchSchemeFetch(
  globalThis.fetch.bind(globalThis),
  recoverSession,
);

const { tauriInternals, eventPluginInternals } = createTauriInternals({
  getSession: () => currentSession,
  waitForSession: () => sessionPromise,
  onSessionLost: recoverSession,
});

(globalThis as { __TERAX_REMOTE__?: boolean }).__TERAX_REMOTE__ = true;
// The page reads as the web app from its first paint, before the app
// boots and keeps it via useWindowTitle.
if (typeof document !== "undefined") document.title = "Terax Web-App";
(
  globalThis as { __TAURI_INTERNALS__?: typeof tauriInternals }
).__TAURI_INTERNALS__ = tauriInternals;
(
  globalThis as {
    __TAURI_EVENT_PLUGIN_INTERNALS__?: typeof eventPluginInternals;
  }
).__TAURI_EVENT_PLUGIN_INTERNALS__ = eventPluginInternals;

function setReconnectBanner(visible: boolean): void {
  if (typeof document === "undefined") return;
  const existing = document.getElementById(BANNER_ID);
  if (!visible) {
    existing?.remove();
    return;
  }
  if (existing || !document.body) return;
  const banner = document.createElement("div");
  banner.id = BANNER_ID;
  const label = document.createElement("span");
  label.textContent = "Reconnecting to Terax...";
  const reload = document.createElement("button");
  reload.type = "button";
  reload.textContent = "Reload now";
  Object.assign(reload.style, {
    marginLeft: "10px",
    padding: "2px 8px",
    borderRadius: "4px",
    border: "0",
    background: "#fff",
    color: "#111",
    fontSize: "11px",
    fontWeight: "600",
    cursor: "pointer",
  });
  reload.addEventListener("click", () => window.location.reload());
  banner.append(label, reload);
  Object.assign(banner.style, {
    position: "fixed",
    top: "8px",
    left: "50%",
    transform: "translateX(-50%)",
    zIndex: "99999",
    padding: "6px 12px",
    borderRadius: "6px",
    background: "#b45309",
    color: "#fff",
    fontSize: "12px",
    fontWeight: "600",
    fontFamily: "system-ui, sans-serif",
    boxShadow: "0 4px 12px rgba(0, 0, 0, 0.3)",
  });
  document.body.appendChild(banner);
}

/** Another tab of this device opened the app and took over its session. */
function showSupersededNotice(): void {
  if (typeof document === "undefined" || !document.body) return;
  setReconnectBanner(false);
  if (document.getElementById(SUPERSEDED_ID)) return;
  const overlay = document.createElement("div");
  overlay.id = SUPERSEDED_ID;
  Object.assign(overlay.style, {
    position: "fixed",
    inset: "0",
    zIndex: "100000",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: "12px",
    background: "rgba(0, 0, 0, 0.75)",
    color: "#fff",
    fontFamily: "system-ui, sans-serif",
    fontSize: "14px",
  });
  const message = document.createElement("p");
  message.textContent = "Terax was opened in another tab on this device.";
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Use it here";
  Object.assign(button.style, {
    padding: "6px 14px",
    borderRadius: "6px",
    border: "0",
    background: "#fff",
    color: "#111",
    fontWeight: "600",
    cursor: "pointer",
  });
  button.addEventListener("click", () => window.location.reload());
  overlay.append(message, button);
  document.body.appendChild(overlay);
}

async function bootstrap(): Promise<void> {
  // Every page load opens a new session, never the previous page's. Its
  // relay still holds that page's event listeners, and callback ids restart
  // at 1 here, so they would land on this page's handlers: every event ran
  // once per earlier page (tabs doubled on each trip to the monitor and
  // back). The new session replaces the old relay, which closes with them.
  // Reconnects within this page keep the session (EventSource retries).
  const res = await fetchRetryingRateLimit(
    globalThis.fetch.bind(globalThis),
    "/api/app/session",
    {
      method: "POST",
      headers: {
        "X-Terax-Remote": "1",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    },
  );
  if (!res.ok) {
    throw new Error(`Failed to open remote session: ${res.status}`);
  }
  const session = (await res.json()) as RemoteSessionState;
  currentSession = session;
  tauriInternals.metadata.currentWindow.label = session.label;
  tauriInternals.metadata.currentWebview.label = session.label;
  (globalThis as { __TERAX_REMOTE_SESSION__?: RemoteSessionState })
    .__TERAX_REMOTE_SESSION__ = session;
  resolveSession(session);

  await new Promise<void>((resolve) => {
    const source = new EventSource(
      `/api/app/callbacks?session=${encodeURIComponent(session.id)}`,
    );
    let opened = false;
    source.onopen = () => {
      setReconnectBanner(false);
      if (!opened) {
        opened = true;
        resolve();
      }
    };
    source.addEventListener("callback", (ev) => {
      try {
        const msg = JSON.parse((ev as MessageEvent<string>).data) as {
          id: number;
          payload: unknown;
        };
        tauriInternals.runCallback(msg.id, decodeRelayPayload(msg.payload));
      } catch (err) {
        console.error("remote-runtime: invalid callback payload", err);
      }
    });
    source.addEventListener("reset", () => {
      window.location.reload();
    });
    source.addEventListener("superseded", () => {
      // Stop here: reconnecting would open a session and take it back.
      // "Use it here" reloads, which opens a new session and takes over.
      source.close();
      recovery.stop();
      showSupersededNotice();
      if (!opened) {
        opened = true;
        resolve();
      }
    });
    source.onerror = () => {
      // CONNECTING: the browser retries by itself (the server is unreachable).
      // CLOSED: the server refused the stream, which for a page that was
      // connected means its session is gone. The browser never retries that.
      if (source.readyState === EventSource.CLOSED) {
        if (!opened) {
          opened = true;
          resolve();
        }
        recoverSession();
      } else if (opened) {
        setReconnectBanner(true);
      } else {
        opened = true;
        resolve();
      }
    };
  });
}

(
  globalThis as { __TERAX_REMOTE_READY__?: Promise<void> }
).__TERAX_REMOTE_READY__ = bootstrap().catch((err) => {
  console.error("remote-runtime bootstrap failed", err);
});
