import { invoke } from "@tauri-apps/api/core";
import type { Tab } from "@/modules/tabs";
import { dropHandoffReplays, queueHandoffReplay } from "@/modules/terminal/lib/handoffSession";
import {
  buildAttachHandoff,
  buildCommitHandoff,
  buildRollbackHandoff,
  type PtyHandoffCheckpoint,
  type PtyReplayPayload,
} from "@/modules/terminal/lib/ptyHandoff";
import { planRescue } from "./rescue";
import {
  freshTerminalTab,
  hydrateTabs,
  stampHandoffAttachments,
  type SerializedTab,
} from "./serialize";
import type { SpaceMeta, SpaceState } from "./store";

/** The set a relay parked for its own label, as `remote_take_parked` returns it. */
export type ParkedTake = {
  handoffId: string;
  checkpoints: PtyHandoffCheckpoint[];
};

export type ParkedAdoption = {
  perSpace: Array<{ spaceId: string; tabs: SerializedTab[] }>;
  matchedPtyIds: number[];
  /** Frozen PTYs no saved leaf claimed; each becomes a recovered terminal. */
  orphanPtyIds: number[];
};

/**
 * The tabs a reloaded page adopts from its own parked set.
 *
 * Matching is the rescue's: a saved leaf claims a frozen PTY only when both
 * its id and the process instance agree, so a stale layout never takes a
 * shell. Matched leaves are stamped with their attachment before hydration,
 * so they mount onto the live PTY instead of spawning a fresh shell.
 */
export function planParkedAdoption(input: {
  spaces: SpaceMeta[];
  states: Map<string, SpaceState>;
  fromWindow: string;
  checkpoints: PtyHandoffCheckpoint[];
  ptyInstance: string;
}): ParkedAdoption {
  const plan = planRescue(input);
  const perSpace = plan.perSpace.map((space) => ({
    spaceId: space.spaceId,
    tabs: stampHandoffAttachments(
      space.tabs,
      input.checkpoints,
      space.leafPtyIds,
    ),
  }));
  const matchedPtyIds = plan.perSpace.flatMap((space) =>
    space.leafPtyIds.filter((id): id is number => id !== null),
  );
  return {
    perSpace,
    matchedPtyIds,
    orphanPtyIds: plan.orphanPtyIds,
  };
}

/** Tauri command home for the parked set; `null` when nothing was parked. */
export async function takeParkedTerminals(): Promise<ParkedTake | null> {
  return (await invoke<ParkedTake | null>("remote_take_parked")) ?? null;
}

/**
 * Takes the parked set through `pty_attach`, stamps the saved leaves, and
 * commits. Returns the tabs to restore; a shell that was never saved comes
 * back as a recovered terminal in `orphanSpaceId`.
 *
 * Any failure after the take drops the queued replays and rolls the PTYs back
 * to this relay, so the caller can continue a normal boot.
 */
export async function adoptParkedTerminals(input: {
  take: ParkedTake;
  spaces: SpaceMeta[];
  states: Map<string, SpaceState>;
  fromWindow: string;
  ptyInstance: string;
  orphanSpaceId: string;
  allocId: () => number;
}): Promise<Tab[]> {
  const { take, allocId } = input;
  const plan = planParkedAdoption({
    spaces: input.spaces,
    states: input.states,
    fromWindow: input.fromWindow,
    checkpoints: take.checkpoints,
    ptyInstance: input.ptyInstance,
  });
  const ids = [...plan.matchedPtyIds, ...plan.orphanPtyIds];
  if (ids.length === 0) return [];

  let replays: PtyReplayPayload[] = [];
  try {
    replays =
      (await invoke<PtyReplayPayload[]>(
        "pty_attach",
        buildAttachHandoff(take.handoffId, ids),
      )) ?? [];
    const got = new Set(replays.map((replay) => replay.ptyId));
    const missing = ids.filter((id) => !got.has(id));
    if (missing.length > 0) {
      throw new Error(`terminal(s) ${missing.join(", ")} returned no replay`);
    }
    for (const replay of replays) queueHandoffReplay(replay);

    const hydrated: Tab[] = [];
    for (const space of plan.perSpace) {
      hydrated.push(
        ...hydrateTabs(space.tabs, space.spaceId, allocId, { keepPty: true }),
      );
    }

    const byPty = new Map(
      take.checkpoints.map((checkpoint) => [checkpoint.ptyId, checkpoint]),
    );
    for (const ptyId of plan.orphanPtyIds) {
      const checkpoint = byPty.get(ptyId);
      if (!checkpoint) continue;
      const tab = freshTerminalTab(input.orphanSpaceId, null, allocId);
      tab.title = "Recovered terminal";
      tab.cold = false;
      if (tab.paneTree.kind === "leaf") {
        tab.paneTree = {
          ...tab.paneTree,
          ptyAttachment: {
            ptyId,
            checkpoint: checkpoint.checkpoint,
            cols: checkpoint.cols,
            rows: checkpoint.rows,
          },
        };
      }
      hydrated.push(tab);
    }

    await invoke(
      "pty_commit_handoff",
      buildCommitHandoff(
        take.handoffId,
        replays.map((replay) => ({
          ptyId: replay.ptyId,
          attachToken: replay.attachToken,
          leaseEpoch: replay.leaseEpoch,
        })),
      ),
    );
    return hydrated;
  } catch (error) {
    dropHandoffReplays(ids);
    await invoke(
      "pty_rollback_handoff",
      buildRollbackHandoff(take.handoffId, ids),
    ).catch(() => undefined);
    throw error;
  }
}
