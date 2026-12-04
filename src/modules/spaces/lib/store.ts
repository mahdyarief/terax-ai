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
  /** Webview label hosting this space. undefined/null => "main" for compat. */
  hostWindowLabel?: string | null;
  /**
   * The browser relay this space left, if any: when that device opens /app
   * again it reclaims the space wherever it is now. Absent on old registries.
   */
  returnTo?: string;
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
  // `view` replaced `hostWindowLabel` in the store; both are read for one
  // release, and the window keeps using the older name until Phase 3 ends.
  const { view, ...rest } = space as SpaceMeta & { view?: string | null };
  return {
    ...rest,
    hostWindowLabel: view ?? space.hostWindowLabel ?? "main",
  };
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
