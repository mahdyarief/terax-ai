import { native } from "@/modules/ai/lib/native";
import { usePreferencesStore } from "@/modules/settings/preferences";
import type { Tab } from "@/modules/tabs";
import { DEFAULT_SPACE_ID } from "@/modules/tabs/lib/useTabs";
import { isLeaf, type PaneNode } from "@/modules/terminal/lib/panes";
import { getPtyInstanceId } from "@/modules/terminal/lib/ptyInstance";
import { parseWorkspaceScopeKey, type WorkspaceEnv } from "@/modules/workspace";
import { useEffect, useRef } from "react";
import { activeSpaceEnv, freshTabCwd } from "./activeSpace";
import { freshTerminalTab, hydrateTabs, setLivePtyInstance } from "./serialize";
import {
  loadAll,
  type SpaceMeta,
  type SpaceState,
  saveActiveId,
  saveSpacesList,
} from "./store";
import { selectHostedSpaces, useSpaces } from "./useSpaces";

export function spacesForWindow(
  spaces: SpaceMeta[],
  windowLabel: string,
): SpaceMeta[] {
  return selectHostedSpaces(spaces, windowLabel);
}

/**
 * The spaces the store says this window shows, and their tabs. A pane whose
 * shell is still running (`setLivePtyInstance`) views it; any other spawns a
 * new one. No other window restores these spaces, so nothing renders twice.
 */
export function restoreHostedTabs(
  spaces: SpaceMeta[],
  states: Map<string, SpaceState>,
  windowLabel: string,
  allocId: () => number,
): { hosted: SpaceMeta[]; restored: Tab[] } {
  const hosted = spacesForWindow(spaces, windowLabel);
  const restored: Tab[] = [];
  for (const space of hosted) {
    const st = states.get(space.id);
    if (st) restored.push(...hydrateTabs(st.tabs, space.id, allocId));
  }
  return { hosted, restored };
}

type Params = {
  ready: boolean;
  launchCwd: string | null;
  home: string | null;
  windowLabel: string;
  allocId: () => number;
  /** Reserves this window's block of tab ids before any tab is created. */
  reserveIdBase: () => Promise<void>;
  replaceTabs: (tabs: Tab[], activeId: number) => void;
  /** Drops the starting tab of a window that hosts no space yet. */
  dropBootPlaceholder: () => void;
  markBooted: () => void;
  setActiveSpaceForNewTabs: (id: string) => void;
  adoptWorkspaceEnv: (env: WorkspaceEnv) => Promise<string | null>;
};

function uniqueCwds(tabs: Tab[]): string[] {
  const set = new Set<string>();
  const walk = (n: PaneNode) => {
    if (isLeaf(n)) {
      if (n.cwd) set.add(n.cwd);
      return;
    }
    for (const c of n.children) walk(c);
  };
  for (const t of tabs) if (t.kind === "terminal") walk(t.paneTree);
  return [...set];
}

export function useSpacesBoot({
  ready,
  launchCwd,
  home,
  windowLabel,
  allocId,
  reserveIdBase,
  replaceTabs,
  dropBootPlaceholder,
  markBooted,
  setActiveSpaceForNewTabs,
  adoptWorkspaceEnv,
}: Params) {
  const done = useRef(false);

  useEffect(() => {
    if (!ready || done.current) return;
    done.current = true;

    void (async () => {
      try {
        // Ids first: a tab minted before the reservation could collide with
        // another window's tab.
        await reserveIdBase();
        const { spaces: registry, activeIdByWindow, states } = await loadAll();

        useSpaces.setState({ windowLabel });

        if (registry.length === 0) {
          // First run: there is no persisted space at all. Create the default
          // space for this window (home window is "main").
          const meta: SpaceMeta = {
            id: DEFAULT_SPACE_ID,
            name: "Default",
            root: launchCwd ?? home ?? null,
            env: parseWorkspaceScopeKey(
              usePreferencesStore.getState().defaultWorkspaceEnv,
            ),
            hostWindowLabel: windowLabel || "main",
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
          await saveSpacesList([meta]);
          await saveActiveId(DEFAULT_SPACE_ID);
          setActiveSpaceForNewTabs(DEFAULT_SPACE_ID);
          useSpaces.getState().hydrate([meta], DEFAULT_SPACE_ID);
          return;
        }

        // Panes whose shells are still running (this window reloaded, or the
        // space was shown elsewhere) view them instead of spawning new ones.
        setLivePtyInstance(await getPtyInstanceId().catch(() => null));
        const { hosted, restored } = restoreHostedTabs(
          registry,
          states,
          windowLabel,
          allocId,
        );

        if (hosted.length === 0) {
          // No space is shown here yet. Keep the full registry for the
          // switcher, and an empty tab list until one is moved here.
          useSpaces.getState().hydrate(registry, null, {});
          setActiveSpaceForNewTabs("");
          dropBootPlaceholder();
          return;
        }

        const perWindow = activeIdByWindow[windowLabel] ?? null;
        const saveActive = registry.some((s) => s.id === perWindow)
          ? perWindow!
          : hosted[0].id;
        setActiveSpaceForNewTabs(saveActive);

        // Apply the space's env+home before the fresh-tab fallback and spawns
        // below; env is set synchronously so cwd resolution picks WSL vs local.
        const env = activeSpaceEnv(hosted, saveActive);
        const restoredHome = await adoptWorkspaceEnv(env);

        // Active space must never be empty, else its tab list shows nothing.
        if (!restored.some((t) => t.spaceId === saveActive)) {
          const activeSpaceRoot = hosted.find((s) => s.id === saveActive)?.root;
          const cwd = freshTabCwd(env, restoredHome, launchCwd, home, activeSpaceRoot);
          restored.push(freshTerminalTab(saveActive, cwd, allocId));
        }

        await Promise.allSettled(
          uniqueCwds(restored).map((cwd) => native.workspaceAuthorize(cwd)),
        );

        const initialActiveIndex: Record<string, number> = {};
        for (const space of hosted) {
          const st = states.get(space.id);
          if (st) initialActiveIndex[space.id] = st.activeTabIndex;
        }
        // Registry keeps every space (the switcher needs to show spaces hosted
        // by other windows); only this window's tabs were restored above.
        useSpaces.getState().hydrate(registry, saveActive, initialActiveIndex);

        const inActive = restored.filter((t) => t.spaceId === saveActive);
        const idx = states.get(saveActive)?.activeTabIndex ?? 0;
        const activeTab = inActive[idx] ?? inActive[0] ?? restored[0];
        replaceTabs(restored, activeTab.id);
      } catch (e) {
        console.error("[terax] spaces boot failed:", e);
      } finally {
        markBooted();
      }
    })();
  }, [
    ready,
    launchCwd,
    home,
    windowLabel,
    allocId,
    replaceTabs,
    dropBootPlaceholder,
    markBooted,
    setActiveSpaceForNewTabs,
    adoptWorkspaceEnv,
  ]);
}
