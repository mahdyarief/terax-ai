import { fsListDirsScoped, type ScopedDirListing } from "@/web/remoteApi";
import { errorMessage } from "@/core/errorMessage";
import { folderPickerRequest, settleFolderPicker } from "./folderPickerStore";

import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";

/** Remote folder picker modal/sheet (§9.2). Renders while a pick is pending. */
export function BrowserFolderPicker() {
  const [listing, setListing] = createSignal<ScopedDirListing | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [path, setPath] = createSignal<string | undefined>(undefined);

  const load = (spaceId: string, target?: string) => {
    setError(null);
    setListing(null);
    void fsListDirsScoped(spaceId, target).then(
      (result) => setListing(result),
      (err) => setError(errorMessage(err)),
    );
  };

  createEffect(folderPickerRequest, (req) => {
    setPath(req?.start);
    if (req) load(req.spaceId, req.start);
    else setListing(null);
  });

  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape" && folderPickerRequest()) {
      event.preventDefault();
      settleFolderPicker(null);
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("keydown", onKey);
    onCleanup(() => window.removeEventListener("keydown", onKey));
  }

  return (
    <Show when={folderPickerRequest()}>
      {(req) => (
        <div
          class="fixed inset-0 z-50 flex items-center justify-center bg-background/60 p-2 sm:p-4"
          onClick={(event) => {
            if (event.target === event.currentTarget) settleFolderPicker(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Choose a folder inside your spaces"
            class="flex h-full max-h-none w-full flex-col overflow-hidden rounded-none border border-border bg-card shadow-lg sm:h-auto sm:max-h-[85vh] sm:max-w-lg sm:rounded-lg"
          >
            <header class="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
              <span class="min-w-0 flex-1 truncate text-sm font-medium">Choose a folder inside your spaces</span>
              <button type="button" aria-label="Cancel folder picker" onClick={() => settleFolderPicker(null)} class="min-h-11 shrink-0 rounded px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground sm:min-h-0">Cancel</button>
            </header>
            <div class="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5 text-[11px]">
              <button
                type="button"
                disabled={!listing() || listing()!.parent === null}
                onClick={() => {
                  const l = listing();
                  if (l?.parent) {
                    setPath(l.parent);
                    load(req().spaceId, l.parent);
                  }
                }}
                class="min-h-11 shrink-0 rounded border border-border px-2 disabled:opacity-40 sm:min-h-0"
              >
                Up
              </button>
              <span class="min-w-0 flex-1 truncate font-mono text-muted-foreground" title={listing()?.path ?? path()}>
                {listing()?.path ?? path() ?? "…"}
              </span>
            </div>
            <div class="min-h-0 flex-1 overflow-auto py-1">
              <Show when={error()}>
                {(e) => (
                  <p role="alert" class="p-4 text-xs text-destructive">
                    {e()}
                  </p>
                )}
              </Show>
              <Show when={!error() && !listing()}>
                <p class="p-4 text-xs text-muted-foreground">Loading…</p>
              </Show>
              <Show when={listing()}>
                {(l) => (
                  <>
                    <Show when={l().dirs.length === 0}>
                      <p class="p-4 text-xs text-muted-foreground">No folders here</p>
                    </Show>
                    <For each={l().dirs}>
                      {(dir) => (
                        <button
                          type="button"
                          onClick={() => {
                            setPath(dir.path);
                            load(req().spaceId, dir.path);
                          }}
                          class="flex min-h-11 w-full cursor-pointer items-center truncate px-3 text-left text-xs hover:bg-accent sm:min-h-0 sm:py-1.5"
                        >
                          {dir.name}
                        </button>
                      )}
                    </For>
                    <Show when={l().truncated}>
                      <p class="px-3 py-2 text-[11px] text-muted-foreground">
                        Showing the first 500 folders
                      </p>
                    </Show>
                  </>
                )}
              </Show>
            </div>
            <footer class="flex shrink-0 justify-end gap-2 border-t border-border px-3 py-2">
              <button
                type="button"
                disabled={!listing()}
                onClick={() => {
                  const l = listing();
                  if (l) settleFolderPicker(l.path);
                }}
                class="min-h-11 rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground disabled:opacity-40 sm:min-h-0 sm:py-1.5"
              >
                Use this folder
              </button>
            </footer>
          </div>
        </div>
      )}
    </Show>
  );
}
