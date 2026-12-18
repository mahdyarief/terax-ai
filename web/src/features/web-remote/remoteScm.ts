import {
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  onCleanup,
  type Accessor,
} from "solid-js";
import type { ScmSummary_Serialize } from "@/core/commands";
import { useStateStreamToken, useTopic } from "@/core/state";
import type { StateValue } from "@/core/stream";

import { errorMessage } from "@/core/errorMessage";
import { scmOpenScoped, type ScmOpenScoped } from "@/web/remoteApi";

type RemoteScm =
  | { state: "loading" }
  | { state: "unavailable"; message: string }
  | { state: "error"; message: string }
  | { state: "open"; repoId: string; summaryTopic: string; filesTopic: string };

const [remoteScmSummary, setRemoteScmSummary] =
  createSignal<ScmSummary_Serialize | null>(null);
const [remoteScmOpen, setRemoteScmOpen] =
  createSignal<RemoteScm>({ state: "loading" });
const [remoteScmRefresh, setRemoteScmRefresh] = createSignal(0);

/** Status-bar branch pill source in /app/ (§7.3). */
export const remoteScmSummarySignal = remoteScmSummary;
/** Result of the single per-space scm_open_scoped owned by App.tsx. */
export const remoteScmState = remoteScmOpen;
export function refreshRemoteScm() {
  setRemoteScmRefresh((value) => value + 1);
}

/**
 * Topic names only exist after the async open, and useTopic must run at setup,
 * so each topic gets its own re-rooted scope.
 */
export function useDynamicTopic(
  topic: Accessor<string | null>,
): Accessor<StateValue | undefined> {
  const [value, setValue] = createSignal<StateValue | undefined>();
  let dispose: (() => void) | undefined;
  createEffect(topic, (name) => {
    dispose?.();
    dispose = undefined;
    setValue(undefined);
    if (!name) return;
    dispose = createRoot((d) => {
      const store = useTopic(name);
      createEffect(() => store.value, (next) => {
        setValue(next);
      });
      return d;
    });
  });
  onCleanup(() => dispose?.());
  return value;
}

/**
 * Opens the active space's repository once (§7.3) and mirrors its summary to
 * the module signal the status bar reads.
 */
export function useRemoteScm(spaceId: Accessor<string | undefined>) {
  const token = useStateStreamToken();
  const key = () => {
    const id = spaceId();
    const t = token();
    const refresh = remoteScmRefresh();
    return t && id ? `${t}\u0000${id}\u0000${refresh}` : null;
  };
  createEffect(key, () => {
    if (!key()) {
      setRemoteScmOpen({ state: "loading" });
      return;
    }
    let stale = false;
    onCleanup(() => {
      stale = true;
    });
    setRemoteScmOpen({ state: "loading" });
    void scmOpenScoped(token()!, spaceId()!).then(
      (result: ScmOpenScoped) => {
        if (stale) return;
        setRemoteScmOpen(
          result === null
            ? { state: "unavailable", message: "The active workspace is not inside a Git repository." }
            : "unavailable" in result
              ? { state: "unavailable", message: result.unavailable }
              : { state: "open", ...result },
        );
      },
      (error: unknown) => {
        if (!stale) setRemoteScmOpen({ state: "error", message: errorMessage(error) });
      },
    );
  });
  const summaryTopic = createMemo(() => {
    const state = remoteScmOpen();
    return state.state === "open" ? state.summaryTopic : null;
  });
  const summaryValue = useDynamicTopic(summaryTopic);
  createEffect(summaryValue, (value) => {
    setRemoteScmSummary((value as ScmSummary_Serialize | undefined) ?? null);
  });
  onCleanup(() => {
    setRemoteScmSummary(null);
    setRemoteScmOpen({ state: "loading" });
  });
  return { open: remoteScmOpen, summary: remoteScmSummary };
}
