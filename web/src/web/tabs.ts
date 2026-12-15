import { createSignal, onCleanup, type Accessor } from "solid-js";
import { documentQuery, newDocumentNonce } from "./api";

export type RemotePane = {
  leafId: number;
  ptyId: number | null;
  active: boolean;
};

export type RemoteTab = {
  window: string;
  id: number;
  title: string;
  kind: string;
  spaceId?: string;
  workspace?: { key: string; label: string };
  spaceName?: string;
  spaceColor?: number;
  cwd?: string;
  mode?: "terminal" | "blocks";
  panes?: RemotePane[];
  agent?: { kind: string | null; state: string } | null;
};

export type TabSnapshot = { version: number; tabs: RemoteTab[] };

export type TabsStatus = "connecting" | "live" | "reconnecting" | "revoked" | "denied";

/** A safe-integer snapshot version, or null for malformed frames. */
export function parseSnapshot(data: string): TabSnapshot | null {
  try {
    const parsed = JSON.parse(data) as TabSnapshot;
    if (
      typeof parsed?.version !== "number" ||
      !Number.isSafeInteger(parsed.version) ||
      !Array.isArray(parsed.tabs)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * The registry's whole snapshot over SSE, as Solid signals.
 * A fresh document nonce binds this page's stream; the nonce is resent
 * on mutations (see api.ts). Hidden tabs give the connection back.
 * A closed stream is probed once against /api/me: 401 surfaces as
 * `revoked` (caller clears state and returns to pairing); an
 * authenticated session whose stream is denied (403 / empty scope)
 * surfaces as stable `denied` — no reload, no reconnect loop.
 */
export function createTabsSnapshot(): {
  snapshot: Accessor<TabSnapshot | null>;
  status: Accessor<TabsStatus>;
  nonce: Accessor<string>;
  refresh: () => void;
} {
  const [snapshot, setSnapshot] = createSignal<TabSnapshot | null>(null);
  const [status, setStatus] = createSignal<TabsStatus>("connecting");
  const [nonce] = createSignal(newDocumentNonce());
  let source: EventSource | null = null;
  let generation = 0;
  let probingGeneration = -1;

  function connect(gen: number) {
    const next = new EventSource(`/api/tabs${documentQuery(nonce())}`, {
      withCredentials: true,
    });
    source = next;
    next.addEventListener("tabs", (event) => {
      if (gen !== generation) return;
      const parsed = parseSnapshot((event as MessageEvent<string>).data);
      if (!parsed) return;
      setSnapshot(parsed);
      setStatus("live");
    });
    next.addEventListener("open", () => {
      if (gen === generation) setStatus("live");
    });
    next.addEventListener("error", () => {
      if (gen !== generation) return;
      if (next.readyState === (EventSource.CLOSED ?? 2)) {
        // Server refused the stream. Probe the session once: 401 means
        // unpaired/revoked; any authenticated (or unknown) result is a
        // stable denial — authenticated 403 with an empty scope must
        // never reload/reconnect in a loop.
        setSnapshot(null);
        if (probingGeneration === gen) return;
        probingGeneration = gen;
        setStatus("reconnecting");
        void fetch("/api/me", { credentials: "same-origin" })
          .then((response) => {
            if (gen !== generation) return;
            setStatus(response.status === 401 ? "revoked" : "denied");
          })
          .catch(() => {
            if (gen === generation) setStatus("denied");
          });
      } else {
        setStatus("reconnecting");
      }
    });
  }

  function refresh(): void {
    generation += 1;
    source?.close();
    source = null;
    setSnapshot(null);
    setStatus("connecting");
    if (document.visibilityState !== "hidden") connect(generation);
  }

  const onVisibility = () => {
    if (document.visibilityState === "hidden") {
      generation += 1;
      source?.close();
      source = null;
    } else if (!source && status() !== "denied" && status() !== "revoked") {
      generation += 1;
      connect(generation);
    }
  };
  document.addEventListener("visibilitychange", onVisibility);
  if (document.visibilityState !== "hidden") connect(generation);

  onCleanup(() => {
    generation += 1;
    document.removeEventListener("visibilitychange", onVisibility);
    source?.close();
    source = null;
  });

  return { snapshot, status, nonce, refresh };
}

export function panes(tab: RemoteTab): RemotePane[] {
  return tab.panes ?? [];
}

export function activePane(tab: RemoteTab): RemotePane | null {
  const list = panes(tab);
  return list.find((pane) => pane.active) ?? list[0] ?? null;
}
