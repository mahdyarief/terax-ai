import type { GitChangedFile_Serialize, ScmSummary_Serialize } from "@/core/commands";
import { remoteScmState, useDynamicTopic } from "./remoteScm";
import { RemoteFileViewer } from "./RemoteFileViewer";
import {
  EmptyRepositoryHeader,
  PanelCenter,
} from "@/features/source-control/SourceControlPanel";


import { createMemo, createSignal, For, Show } from "solid-js";

export function RemoteSourceControl(props: { spaceId?: string | null }) {
  const state = () => remoteScmState();
  const summaryTopic = () => {
    const s = state();
    return s.state === "open" ? s.summaryTopic : null;
  };
  const filesTopic = () => {
    const s = state();
    return s.state === "open" ? s.filesTopic : null;
  };
  const summaryValue = useDynamicTopic(summaryTopic);
  const filesValue = useDynamicTopic(filesTopic);
  const summary = createMemo(() => summaryValue() as ScmSummary_Serialize | undefined);
  const files = createMemo(() =>
    Object.values((filesValue() as Record<string, GitChangedFile_Serialize> | undefined) ?? {}),
  );
  const [diff, setDiff] = createSignal<{ path: string; staged: boolean } | null>(null);

  return (
    <Show
      when={state().state === "open"}
      fallback={
        <div class="flex h-full min-h-0 flex-col">
          <EmptyRepositoryHeader />
          <PanelCenter
            title={
              state().state === "unavailable"
                ? "No repository"
                : state().state === "error"
                  ? "Source control error"
                  : "Loading repository"
            }
            body={
              state().state === "unavailable" || state().state === "error"
                ? (state() as { message: string }).message
                : undefined
            }
          />
        </div>
      }
    >
      <div class="flex h-full min-h-0 flex-col">
        <div class="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border px-3 py-2 text-[11px] text-muted-foreground">
          <Show when={summary()} fallback={<span>Loading…</span>}>
            {(s) => (
              <>
                <span class="min-w-0 truncate font-medium text-foreground">{s().branch}</span>
                <Show when={s().isDetached}>
                  <span class="rounded bg-muted px-1 text-[9px] uppercase">detached</span>
                </Show>
                <Show when={(s().ahead ?? 0) > 0}>
                  <span>↑{s().ahead}</span>
                </Show>
                <Show when={(s().behind ?? 0) > 0}>
                  <span>↓{s().behind}</span>
                </Show>
                <span>{s().changedCount} changed</span>
              </>
            )}
          </Show>
        </div>
        <Show
          when={files().length > 0}
          fallback={<p class="p-4 text-xs text-muted-foreground">No changes</p>}
        >
          <div class="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 pb-2">
            <For each={files()}>
              {(file) => (
                <div class="flex h-[30px] items-center gap-2 rounded-md px-2 text-[11px]">
                <span class="w-3 shrink-0 text-center font-mono text-muted-foreground">
                  {file.untracked ? "?" : file.unstaged ? file.worktreeStatus : file.indexStatus}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setDiff({ path: file.path, staged: file.staged && !file.unstaged })
                  }
                  class="min-w-0 flex-1 cursor-pointer truncate text-left hover:underline"
                  title={file.path}
                >
                  {file.path}
                </button>
                <Show when={file.staged || file.unstaged}>
                  <span class="shrink-0 text-[9px] uppercase text-muted-foreground">
                    {file.staged ? "Staged" : "Unstaged"}
                  </span>
                </Show>
                <button
                  type="button"
                  onClick={() =>
                    setDiff({ path: file.path, staged: file.staged && !file.unstaged })
                  }
                  class="shrink-0 rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  View diff
                </button>
              </div>
            )}
            </For>
          </div>
        </Show>
        <Show when={diff()}>
          {(d) => (
            <RemoteFileViewer
              spaceId={props.spaceId ?? ""}
              path={d().path}
              mode="diff"
              repoId={(state() as { repoId?: string }).repoId}
              staged={d().staged}
              onClose={() => setDiff(null)}
            />
          )}
        </Show>
      </div>
    </Show>
  );
}
