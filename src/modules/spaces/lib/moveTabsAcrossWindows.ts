import {
  buildCommitHandoff,
  buildDetachHandoff,
  buildPrepareHandoff,
  buildRollbackHandoff,
  type PtyHandoffCheckpoint,
  type PtyReplayPayload,
} from "@/modules/terminal/lib/ptyHandoff";
import type { SerializedTab } from "./serialize";
import {
  SPACE_TABS_MOVED_EVENT,
  type TabsAttachedPayload,
  type TabsMovedPayload,
} from "./crossWindowSync";

export type { TabsAttachedPayload, TabsMovedPayload };
export { SPACE_TABS_ATTACHED_EVENT } from "./crossWindowSync";

class SourceUnavailableError extends Error {
  constructor() {
    super("source-unavailable");
    this.name = "SourceUnavailableError";
  }
}

type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

type Options = {
  handoffId: string;
  tabs: SerializedTab[];
  ptyIds: number[];
  leafPtyIds: Array<number | null>;
  targetWindow: string;
  spaceId: string;
  fromWindow?: string;
  invoke: Invoke;
  emitTo: (window: string, event: string, payload: unknown) => Promise<void>;
  /** Calls `onListening` once an ACK can no longer be missed. */
  waitForAttach: (
    handoffId: string,
    onListening?: () => void,
  ) => Promise<TabsAttachedPayload>;
  onRollback?: (
    replays: PtyReplayPayload[],
    checkpoints: PtyHandoffCheckpoint[],
  ) => void;
};

export async function moveTabsAcrossWindows({
  handoffId,
  tabs,
  ptyIds,
  leafPtyIds,
  targetWindow,
  spaceId,
  fromWindow = "main",
  invoke,
  emitTo,
  waitForAttach,
  onRollback,
}: Options): Promise<
  { ok: true; attached: TabsAttachedPayload } | { ok: false; error: string }
> {
  let emitted = false;
  let checkpoints: PtyHandoffCheckpoint[] = [];
  try {
    checkpoints = (await invoke("pty_prepare_handoff", {
      ...buildPrepareHandoff(handoffId, ptyIds, targetWindow),
    })) as PtyHandoffCheckpoint[];
    await invoke("pty_detach", buildDetachHandoff(handoffId, ptyIds));
    const payload: TabsMovedPayload = {
      spaceId,
      fromWindow,
      toWindow: targetWindow,
      handoffId,
      tabs,
      leafPtyIds,
      checkpoints,
    };
    // Listen before telling the target: in a browser, registering takes a
    // round trip, and an ACK sent before it is lost (the move then times out).
    let listening!: () => void;
    const isListening = new Promise<void>((resolve) => {
      listening = resolve;
    });
    const ack = waitForAttach(handoffId, listening);
    ack.catch(() => {});
    await Promise.race([isListening, ack.then(() => {}, () => {})]);
    await emitTo(targetWindow, SPACE_TABS_MOVED_EVENT, payload);
    emitted = true;
    const attached = await ack;
    if (attached.error) throw new Error(attached.error);
    await invoke(
      "pty_commit_handoff",
      buildCommitHandoff(
        handoffId,
        attached.replays.map((replay) => ({
          ptyId: replay.ptyId,
          attachToken: replay.attachToken,
          leaseEpoch: replay.leaseEpoch,
        })),
      ),
    );
    return { ok: true, attached };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (emitted) {
      const correction: TabsMovedPayload = {
        spaceId,
        fromWindow,
        toWindow: targetWindow,
        handoffId,
        tabs: [],
        leafPtyIds: [],
        checkpoints: [],
        rolledBack: true,
      };
      await Promise.resolve(
        emitTo(targetWindow, SPACE_TABS_MOVED_EVENT, correction),
      ).catch(() => {});
    }
    try {
      const replays = (await invoke(
        "pty_rollback_handoff",
        buildRollbackHandoff(handoffId, ptyIds),
      )) as PtyReplayPayload[] | undefined;
      if (replays) onRollback?.(replays, checkpoints);
    } catch (rollbackError) {
      console.error("[terax] handoff failed and could not roll back", {
        handoffId,
        reason,
        rollback:
          rollbackError instanceof Error
            ? rollbackError.message
            : String(rollbackError),
      });
      // The source window is gone; nobody can resume these sessions, so close
      // them here rather than leaving orphaned native processes behind.
      await Promise.all(
        checkpoints.map((checkpoint) =>
          // The PTY is mid-handoff, so the backend only closes it for the
          // transaction that owns it.
          invoke("pty_close", { id: checkpoint.ptyId, handoffId }).catch(
            () => {},
          ),
        ),
      );
      // Keep the first failure visible: it is the actual cause, while
      // "source-unavailable" only says the rollback could not repair it.
      return {
        ok: false,
        error: `${new SourceUnavailableError().message}: ${reason}`,
      };
    }
    return { ok: false, error: reason };
  }
}
