import { useEffect, useState } from "react";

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
  /** Index into the app's space palette, when the space has a colour. */
  spaceColor?: number;
  cwd?: string;
  mode?: "terminal" | "blocks";
  panes?: RemotePane[];
  agent?: { kind: string | null; state: string } | null;
};

export type TabSnapshot = { version: number; tabs: RemoteTab[] };

export type TabsStatus = "connecting" | "live" | "reconnecting";

/**
 * The registry's whole snapshot, pushed on connect and on every change. A
 * heartbeat keeps the stream alive; EventSource reconnects on its own.
 */
export function useTabsSnapshot(): {
  snapshot: TabSnapshot | null;
  status: TabsStatus;
} {
  const [snapshot, setSnapshot] = useState<TabSnapshot | null>(null);
  const [status, setStatus] = useState<TabsStatus>("connecting");

  useEffect(() => {
    let source: EventSource | null = null;
    const connect = () => {
      const next = new EventSource("/api/tabs");
      next.addEventListener("tabs", (event) => {
        const message = event as MessageEvent<string>;
        try {
          setSnapshot(JSON.parse(message.data) as TabSnapshot);
          setStatus("live");
        } catch {
          // A malformed frame is skipped; the next one replaces it.
        }
      });
      next.addEventListener("open", () => setStatus("live"));
      next.addEventListener("error", () => setStatus("reconnecting"));
      source = next;
    };
    // A browser allows six connections to a plain-HTTP host across all its
    // tabs; a hidden monitor gives this one back so an /app page can use it.
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        source?.close();
        source = null;
      } else if (!source) connect();
    };
    document.addEventListener("visibilitychange", onVisibility);
    if (document.visibilityState !== "hidden") connect();
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      source?.close();
    };
  }, []);

  return { snapshot, status };
}

export function panes(tab: RemoteTab): RemotePane[] {
  return tab.panes ?? [];
}

export function activePane(tab: RemoteTab): RemotePane | null {
  const list = panes(tab);
  return list.find((pane) => pane.active) ?? list[0] ?? null;
}
