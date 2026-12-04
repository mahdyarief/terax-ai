import { invoke } from "@tauri-apps/api/core";
import type { WorkspaceEnv } from "@/modules/workspace";
import type { SerializedTab } from "./serialize";

export type SpaceMeta = {
  id: string;
  name: string;
  root: string | null;
  env: WorkspaceEnv;
  /** Opt-in accent, index into SPACE_COLORS. Undefined = theme primary. */
  color?: number;
  /** The window that shows this space (`main` when unset). */
  view?: string | null;
  createdAt: number;
  updatedAt: number;
};

export type SpaceState = {
  tabs: SerializedTab[];
  activeTabIndex: number;
};

// `terax-spaces.json` has one writer: the Rust `spaces` store. These calls
// keep their old signatures so the rest of the app does not change; the file
// is no longer opened from here, so two windows can never race to rewrite it.

export type ActiveSpaceByWindow = Record<string, string | null>;

export function getActiveSpaceIdForWindow(
  map: ActiveSpaceByWindow | null | undefined,
  windowLabel: string,
): string | null {
  return map?.[windowLabel] ?? null;
}

export type LoadedSpaces = {
  spaces: SpaceMeta[];
  activeId: string | null;
  activeIdByWindow: ActiveSpaceByWindow;
  states: Map<string, SpaceState>;
};

export function migrateSpaceMeta(space: SpaceMeta): SpaceMeta {
  // Files written before `view` name the window `hostWindowLabel`; the store
  // writes both, and an old file has only the older name.
  const { hostWindowLabel, ...rest } = space as SpaceMeta & {
    hostWindowLabel?: string | null;
  };
  return { ...rest, view: space.view ?? hostWindowLabel ?? "main" };
}

/** The shape `spaces_load` returns; the store keeps the file's own keys. */
type RawLoaded = {
  spaces?: SpaceMeta[];
  activeId?: string | null;
  activeIdByWindow?: ActiveSpaceByWindow;
  states?: Record<string, SpaceState>;
};

export async function loadAll(): Promise<LoadedSpaces> {
  const raw = await invoke<RawLoaded>("spaces_load");
  return {
    spaces: (raw.spaces ?? []).map(migrateSpaceMeta),
    activeId: raw.activeId ?? null,
    activeIdByWindow: raw.activeIdByWindow ?? {},
    states: new Map(Object.entries(raw.states ?? {})),
  };
}

export async function saveActiveIdForWindow(
  windowLabel: string,
  id: string | null,
): Promise<void> {
  await invoke("spaces_save_active", { window: windowLabel, id });
}

export async function saveSpacesList(spaces: SpaceMeta[]): Promise<void> {
  await invoke("spaces_save_meta", { spaces });
}

export async function saveActiveId(id: string | null): Promise<void> {
  await invoke("spaces_save_active", { id });
}

export async function deleteSpaceData(id: string): Promise<void> {
  await invoke("spaces_delete_tabs", { spaceId: id });
}

export function newSpaceId(): string {
  return `sp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
