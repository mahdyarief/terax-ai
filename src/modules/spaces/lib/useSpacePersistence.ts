import { useCallback, useEffect, useRef } from "react";
import { isRemoteRuntime } from "@/lib/remoteRuntime";
import type { Tab } from "@/modules/tabs";
import { ptyIdForLeaf } from "@/modules/terminal/lib/terminalSessionApi";
import { subscribePtyChanges } from "@/modules/terminal/lib/ptyChanges";
import { getPtyInstanceId } from "@/modules/terminal/lib/ptyInstance";
import { isSerializableTab, serializeTabs } from "./serialize";
import { saveState } from "./store";
import { useSpaces } from "./useSpaces";

const DEBOUNCE_MS = 3000;
/// A browser page can go away without warning, so save it sooner.
const REMOTE_DEBOUNCE_MS = 1000;

type Snapshot = { tabs: Tab[]; activeId: number; activeSpaceId: string };

type Params = Snapshot & {
  /** Gate writes until boot hydration finished, so restore never round-trips. */
  enabled: boolean;
};

type LastWrite = { json: string; activeTabIndex: number };

export function useSpacePersistence({
  tabs,
  activeId,
  activeSpaceId,
  enabled,
}: Params) {
  const last = useRef<Map<string, LastWrite>>(new Map());
  const seeded = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef<Snapshot>({ tabs, activeId, activeSpaceId });
  latest.current = { tabs, activeId, activeSpaceId };
  const instanceId = useRef<string | null>(null);
  const debounceMs = isRemoteRuntime() ? REMOTE_DEBOUNCE_MS : DEBOUNCE_MS;

  // Seed each space's last-known active index from disk so the first flush
  // preserves it for spaces the user never opens (empty json forces one write
  // with the correct index rather than clobbering it to 0).
  if (enabled && !seeded.current) {
    seeded.current = true;
    for (const [id, idx] of Object.entries(
      useSpaces.getState().initialActiveIndex,
    )) {
      last.current.set(id, { json: "", activeTabIndex: idx });
    }
  }

  const flush = useCallback(async (snap: Snapshot): Promise<void> => {
    const spaceState = useSpaces.getState();
    const hosted = new Set(
      spaceState.spaces
        .filter((s) => (s.hostWindowLabel ?? "main") === spaceState.windowLabel)
        .map((s) => s.id),
    );
    const groups = new Map<string, Tab[]>();
    for (const t of snap.tabs) {
      if (!hosted.has(t.spaceId)) continue;
      const arr = groups.get(t.spaceId);
      if (arr) arr.push(t);
      else groups.set(t.spaceId, [t]);
    }

    // The instance id makes the saved PTY ids usable for a rescue: ids
    // restart at 1 in every process, so an old layout's id must not claim a
    // shell that now belongs to someone else.
    const instance =
      instanceId.current ??
      (await getPtyInstanceId().catch(() => null));
    if (instance) instanceId.current = instance;

    const writes: Promise<void>[] = [];
    for (const [spaceId, group] of groups) {
      const serialized = serializeTabs(
        group,
        instance ? { ptyIdForLeaf, ptyInstance: instance } : undefined,
      );
      const prev = last.current.get(spaceId);
      let activeTabIndex = prev?.activeTabIndex ?? 0;
      if (spaceId === snap.activeSpaceId) {
        const idx = group
          .filter(isSerializableTab)
          .findIndex((t) => t.id === snap.activeId);
        if (idx >= 0) activeTabIndex = idx;
      }
      const json = JSON.stringify(serialized);
      if (
        prev &&
        prev.json === json &&
        prev.activeTabIndex === activeTabIndex
      ) {
        continue;
      }
      last.current.set(spaceId, { json, activeTabIndex });
      writes.push(saveState(spaceId, { tabs: serialized, activeTabIndex }));
    }
    await Promise.all(writes);
  }, []);

  const flushNow = useCallback((): Promise<void> => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    return flush(latest.current);
  }, [flush]);

  const schedule = useCallback(
    (snap: Snapshot) => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = null;
        flush(snap);
      }, debounceMs);
    },
    [flush, debounceMs],
  );

  useEffect(() => {
    if (!enabled) return;
    const snap: Snapshot = { tabs, activeId, activeSpaceId };
    schedule(snap);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [tabs, activeId, activeSpaceId, enabled, schedule]);

  // A terminal opening does not change `tabs`, so a flush scheduled only from
  // that would never record the new PTY id before the page dies.
  useEffect(() => {
    if (!enabled) return;
    return subscribePtyChanges(() => schedule(latest.current));
  }, [enabled, schedule]);

  // A browser page can be discarded while a debounce is still pending.
  useEffect(() => {
    if (!enabled || !isRemoteRuntime()) return;
    const onPageHide = () => {
      void flush(latest.current);
    };
    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, [enabled, flush]);

  useEffect(() => {
    if (!enabled) return;
    const onHidden = () => {
      if (document.visibilityState === "hidden") flush(latest.current);
    };
    const onLeave = () => flush(latest.current);
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("blur", onLeave);
    window.addEventListener("beforeunload", onLeave);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("blur", onLeave);
      window.removeEventListener("beforeunload", onLeave);
      flush(latest.current);
    };
  }, [enabled, flush]);

  return { flushNow };
}
