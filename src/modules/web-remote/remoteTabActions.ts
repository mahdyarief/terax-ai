import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef } from "react";

/**
 * A tab action the process performed on the monitor's behalf. The store and
 * the shells are already updated; this window only renders the result, using
 * the id the store minted so both sides name the same tab.
 */
export type RemoteTabAction =
  | { action: "new"; spaceId: string; mode: string; tabId: number }
  | { action: "close"; tabId: number };

type TabActionHandlers = {
  openTab: (spaceId: string, mode: string, tabId: number) => void;
  closeTab: (tabId: number) => void;
};

/**
 * Renders the tab actions the process ran for a paired browser. Nothing here
 * decides anything: a new tab's id comes from the store, and a closed tab's
 * shells are already gone.
 */
export function useRemoteTabActions(handlers: TabActionHandlers): void {
  const latest = useRef(handlers);
  latest.current = handlers;
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    void listen<RemoteTabAction>("remote:tab-action", (event) => {
      const action = event.payload;
      if (action.action === "new") {
        latest.current.openTab(action.spaceId, action.mode, action.tabId);
      } else if (action.action === "close") {
        latest.current.closeTab(action.tabId);
      }
    }).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
}
