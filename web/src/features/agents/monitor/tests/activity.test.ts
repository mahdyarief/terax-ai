import { expect, it } from "vitest";
import {
  activityStatus,
  foldActivity,
  groupByTab,
  HISTORY_LIMIT,
  type ActivityRow,
} from "../activity";

const row = (over: Partial<ActivityRow> = {}): ActivityRow => ({
  tabId: 1,
  leafId: 7,
  title: "Tab 1",
  name: "Claude Code",
  status: "working",
  ...over,
});

it("maps each agent status conservatively and leaves weak states unknown", () => {
  expect(activityStatus("working")).toBe("running");
  expect(activityStatus("spawning")).toBe("running");
  expect(activityStatus("needs-input")).toBe("waiting");
  expect(activityStatus("needs-approval")).toBe("waiting");
  expect(activityStatus("attention")).toBe("waiting");
  expect(activityStatus("done")).toBe("complete");
  expect(activityStatus("finished")).toBe("complete");
  expect(activityStatus("error")).toBe("failed");
  // A bare exit carries no evidence of failure, so it stays unknown.
  expect(activityStatus("exited")).toBe("unknown");
  expect(activityStatus("idle")).toBe("unknown");
  expect(activityStatus("starting")).toBe("unknown");
  expect(activityStatus("made-up")).toBe("unknown");
});

it("never claims complete without a done status", () => {
  const state = foldActivity(undefined, "here", [
    row({ status: "idle" }),
    row({ leafId: 8, status: "starting" }),
  ], new Set([1]));
  expect(Object.values(state.leaves).map((l) => l.status)).toEqual([
    "unknown",
    "unknown",
  ]);
});

it("appends history once per change and bounds it", () => {
  let state = foldActivity(undefined, "here", [row({ status: "working" })], new Set([1]));
  state = foldActivity(state, "here", [row({ status: "needs-input" })], new Set([1]));
  state = foldActivity(state, "here", [row({ status: "needs-input" })], new Set([1]));
  state = foldActivity(state, "here", [row({ status: "working" })], new Set([1]));
  expect(state.leaves["1:7"].history).toEqual(["running", "waiting", "running"]);
  for (let i = 0; i < HISTORY_LIMIT + 3; i++)
    state = foldActivity(state, "here", [
      row({ status: i % 2 ? "working" : "done", updatedAt: 100 + i }),
    ], new Set([1]));
  expect(state.leaves["1:7"].history.length).toBe(HISTORY_LIMIT);
});

it("keeps the previous entry on an out-of-order or duplicate replay", () => {
  let state = foldActivity(undefined, "here", [
    row({ status: "done", updatedAt: 200 }),
  ], new Set([1]));
  state = foldActivity(state, "here", [row({ status: "working", updatedAt: 100 })], new Set([1]));
  expect(state.leaves["1:7"].status).toBe("complete");
  expect(state.leaves["1:7"].raw).toBe("done");
  expect(state.leaves["1:7"].updatedAt).toBe(200);
  state = foldActivity(state, "here", [row({ status: "done", updatedAt: 200 })], new Set([1]));
  expect(state.leaves["1:7"].history).toEqual(["complete"]);
});

it("clears leaves missing from the snapshot and resets on workspace change", () => {
  let state = foldActivity(undefined, "here", [row(), row({ leafId: 8 })], new Set([1]));
  state = foldActivity(state, "here", [], new Set());
  expect(state.leaves).toEqual({});
  state = foldActivity(state, "other", [row({ tabId: 2, leafId: 9 })], new Set([2]));
  expect(state.spaceId).toBe("other");
  expect(Object.keys(state.leaves)).toEqual(["2:9"]);
});

it("keeps an inactive pane while its tab is open, drops it with the tab", () => {
  let state = foldActivity(undefined, "here", [row()], new Set([1]));
  state = foldActivity(state, "here", [], new Set([1]));
  expect(state.leaves["1:7"]?.history).toEqual(["running"]);
  state = foldActivity(state, "here", [], new Set());
  expect(state.leaves).toEqual({});
  state = foldActivity(state, "here", [], undefined);
  expect(state.leaves).toEqual({});
});

it("drops leaves without a leaf id and groups rows by tab in order", () => {
  const state = foldActivity(undefined, "here", [
    row(),
    row({ tabId: 2, leafId: 9, title: "Tab 2", name: "Codex" }),
  ], new Set([1, 2]));
  expect(state.leaves["1:undefined"]).toBeUndefined();
  const groups = groupByTab(
    [
      row(),
      row({ tabId: 2, leafId: 9, title: "Tab 2", name: "Codex" }),
      row({ tabId: 1, leafId: 8, name: "Gemini" }),
    ],
    state,
  );
  expect(groups.map((g) => [g.tabId, g.leaves.length])).toEqual([
    [1, 2],
    [2, 1],
  ]);
  expect(groups[0].leaves[0].activity?.status).toBe("running");
  expect(groups[0].leaves[1].activity).toBeUndefined();
  expect(groups[1].leaves[0].activity?.status).toBe("running");
});
