import { invoke } from "@tauri-apps/api/core";
import {
  dropHandoffReplays,
  queueHandoffReplay,
} from "@/modules/terminal/lib/handoffSession";
import {
  buildAttachHandoff,
  buildCommitHandoff,
  buildRollbackHandoff,
  type PtyHandoffCheckpoint,
  type PtyReplayPayload,
} from "@/modules/terminal/lib/ptyHandoff";
import type { SerializedNode, SerializedTab } from "./serialize";
import type { SpaceMeta, SpaceState } from "./store";

export type RescueSpacePlan = {
  spaceId: string;
  tabs: SerializedTab[];
  /** One entry per serialized terminal leaf, in the order `adoptTabs` walks. */
  leafPtyIds: Array<number | null>;
};

export type RescuePlan = {
  perSpace: RescueSpacePlan[];
  /** Frozen PTYs no saved leaf claimed; each becomes a recovered terminal. */
  orphanPtyIds: number[];
};

/**
 * Adds the spaces only the on-disk registry knows about (a browser can create
 * one after this window booted) so `assignSpaceToWindow` and `setReturnTo`
 * find them instead of mapping over a list that lacks them. Returns the same
 * array when nothing is missing.
 */
export function mergeMissingSpaces(
  current: SpaceMeta[],
  fromDisk: SpaceMeta[],
): SpaceMeta[] {
  const known = new Set(current.map((space) => space.id));
  const missing = fromDisk.filter((space) => !known.has(space.id));
  if (missing.length === 0) return current;
  return [...current, ...missing];
}

/**
 * A rescue that fails after `pty_attach` leaves nothing in `main`. The server
 * rolls the frozen PTYs back to the relay and closes it, so tabs still holding
 * those attachments would show dead shells, queued replays would be applied to
 * them, and a space still hosted here would keep saving over the relay.
 *
 * Cleanup is best effort: one failing hook must not skip the rest or the
 * report, because the server waits for that report before it rolls back.
 *
 * Once main has committed, the shells are main's and the server can no longer
 * roll them back, so nothing is undone and the rescue is reported as done:
 * removing the tabs then would leave live shells that no tab shows.
 */
export async function abandonRescue(input: {
  handoffId: string;
  error: unknown;
  /** True once `pty_commit_handoff` succeeded for this rescue. */
  committed?: boolean;
  ptyIds: number[];
  /** Tabs this rescue created, per space. */
  created: Array<{ spaceId: string; tabIds: number[] }>;
  /** Spaces this rescue took from the relay. */
  takenSpaceIds: string[];
  dropReplays: (ptyIds: number[]) => void;
  detachTabs: (spaceId: string, tabIds: number[]) => void;
  giveBackSpace: (spaceId: string) => void;
  /** `error` is null when the rescue still counts as done. */
  report: (
    handoffId: string,
    error: string | null,
  ) => Promise<unknown> | unknown;
}): Promise<void> {
  if (input.committed) {
    try {
      await input.report(input.handoffId, null);
    } catch {
      // The shells are safe in main either way.
    }
    return;
  }
  const reason =
    input.error instanceof Error ? input.error.message : String(input.error);
  const attempt = (run: () => void) => {
    try {
      run();
    } catch {
      // Best effort: the report below is what the server needs.
    }
  };
  attempt(() => input.dropReplays(input.ptyIds));
  for (const space of input.created) {
    if (space.tabIds.length === 0) continue;
    attempt(() => input.detachTabs(space.spaceId, space.tabIds));
  }
  for (const spaceId of input.takenSpaceIds) {
    attempt(() => input.giveBackSpace(spaceId));
  }
  try {
    await input.report(input.handoffId, reason);
  } catch {
    // An unanswered rescue times out and closes the relay, as before.
  }
}

function leafNodes(
  node: SerializedNode,
): Array<Extract<SerializedNode, { kind: "leaf" }>> {
  if (node.kind === "leaf") return [node];
  return node.children.flatMap(leafNodes);
}

export type FrozenAdoption = {
  plan: RescuePlan;
  /** Every frozen PTY this adoption carries: matched leaves, then orphans. */
  ids: number[];
  matchedPtyIds: number[];
  replays: PtyReplayPayload[];
};

/**
 * Attaches a frozen terminal set: a relay's rescue into `main`, or a reloaded
 * page's own parked set. The caller adopts the tabs from `plan` and then
 * commits; a throw before the commit means it should roll the set back.
 *
 * A handoff id is attached at most once, so the caller takes the plan as a
 * whole instead of attaching per space.
 */
export async function adoptFrozenTerminals(input: {
  handoffId: string;
  spaces: SpaceMeta[];
  states: Map<string, SpaceState>;
  fromWindow: string;
  checkpoints: PtyHandoffCheckpoint[];
  ptyInstance: string;
  liveSpaceIds?: ReadonlySet<string>;
}): Promise<FrozenAdoption> {
  const plan = planRescue(input);
  const matchedPtyIds = plan.perSpace.flatMap((space) =>
    space.leafPtyIds.filter((id): id is number => id !== null),
  );
  const ids = [...matchedPtyIds, ...plan.orphanPtyIds];
  let replays: PtyReplayPayload[] = [];
  if (ids.length > 0) {
    replays =
      (await invoke<PtyReplayPayload[]>(
        "pty_attach",
        buildAttachHandoff(input.handoffId, ids),
      )) ?? [];
    const got = new Set(replays.map((replay) => replay.ptyId));
    const missing = ids.filter((id) => !got.has(id));
    if (missing.length > 0) {
      throw new Error(`terminal(s) ${missing.join(", ")} returned no replay`);
    }
    for (const replay of replays) queueHandoffReplay(replay);
  }
  return { plan, ids, matchedPtyIds, replays };
}

/** The frozen shells now belong to this window. */
export async function commitFrozenTerminals(
  handoffId: string,
  replays: PtyReplayPayload[],
): Promise<void> {
  if (replays.length === 0) return;
  await invoke(
    "pty_commit_handoff",
    buildCommitHandoff(
      handoffId,
      replays.map((replay) => ({
        ptyId: replay.ptyId,
        attachToken: replay.attachToken,
        leaseEpoch: replay.leaseEpoch,
      })),
    ),
  );
}

/** The shells go back to where they were frozen, so the caller can carry on. */
export async function rollbackFrozenTerminals(
  handoffId: string,
  ids: number[],
): Promise<void> {
  dropHandoffReplays(ids);
  await invoke(
    "pty_rollback_handoff",
    buildRollbackHandoff(handoffId, ids),
  ).catch(() => undefined);
}

/**
 * What `main` adopts when a relay is about to close.
 *
 * A saved leaf names its shell by PTY id *and* the process instance that
 * minted it: ids restart at 1 in every process, so a stale id must never claim
 * somebody else's shell. Each PTY belongs to at most one leaf, and the first
 * leaf in tab order wins; the rest stay orphans.
 *
 * A space whose tabs this window already shows (`liveSpaceIds`) is taken over
 * without its saved tabs: the registry can still name a dead relay as host
 * after a handoff to it rolled back, and loading the layout again would
 * double the tabs. Its frozen shells, if any, come back as orphans.
 */
export function planRescue(input: {
  spaces: SpaceMeta[];
  states: Map<string, SpaceState>;
  fromWindow: string;
  checkpoints: PtyHandoffCheckpoint[];
  ptyInstance: string;
  liveSpaceIds?: ReadonlySet<string>;
}): RescuePlan {
  const { spaces, states, fromWindow, checkpoints, ptyInstance } = input;
  const checkpointIds = new Set(checkpoints.map((checkpoint) => checkpoint.ptyId));
  const claimed = new Set<number>();
  const perSpace: RescueSpacePlan[] = [];

  for (const space of spaces) {
    if ((space.hostWindowLabel ?? "main") !== fromWindow) continue;
    if (input.liveSpaceIds?.has(space.id)) {
      perSpace.push({ spaceId: space.id, tabs: [], leafPtyIds: [] });
      continue;
    }
    const tabs = states.get(space.id)?.tabs ?? [];
    const leafPtyIds: Array<number | null> = [];
    for (const tab of tabs) {
      if (tab.kind !== "terminal") continue;
      for (const leaf of leafNodes(tab.tree)) {
        const ptyId = leaf.ptyId;
        const claim =
          typeof ptyId === "number" &&
          leaf.ptyInstance === ptyInstance &&
          checkpointIds.has(ptyId) &&
          !claimed.has(ptyId)
            ? ptyId
            : null;
        if (claim !== null) claimed.add(claim);
        leafPtyIds.push(claim);
      }
    }
    perSpace.push({ spaceId: space.id, tabs, leafPtyIds });
  }

  const orphanPtyIds = checkpoints
    .map((checkpoint) => checkpoint.ptyId)
    .filter((ptyId) => !claimed.has(ptyId));
  return { perSpace, orphanPtyIds };
}
