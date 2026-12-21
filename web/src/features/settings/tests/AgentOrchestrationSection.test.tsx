import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { AgentOrchestrationSection } from "../AgentOrchestrationSection";

const bridge = vi.hoisted(() => ({
  remote: true,
  snapshot: vi.fn(),
  command: vi.fn(),
  read: (): unknown => null,
}));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: bridge.snapshot,
}));
vi.mock("@/core/commands", () => ({
  commands: { workspaceCommand: bridge.command },
}));
vi.mock("@/core/remoteWorkspace", () => ({
  isRemoteWorkspace: () => bridge.remote,
}));
vi.mock("@/core/state", () => ({
  useTopic: () => ({
    get value() {
      return bridge.read();
    },
  }),
}));

const stamp = { bootId: "test", rev: "4" };
const alpha = {
  id: "a",
  name: "Alpha",
  orchestrationManage: true,
  orchestration: { enabled: false, revision: 2, activationEpoch: 2 },
};
const beta = { ...alpha, id: "b", name: "Beta", orchestrationManage: false };
const initial = { stamp, spaces: [alpha, beta], activeId: "a" };

afterEach(() => {
  cleanup();
  bridge.remote = true;
  vi.resetAllMocks();
});

it("pins the selected Space across remote focus changes and fails closed on revocation", async () => {
  const [state, update] = createSignal(initial);
  bridge.read = state;
  const view = render(() => <AgentOrchestrationSection />);
  const control = await view.findByRole("switch", {
    name: "Agent Orchestration for Alpha",
  });
  update({ ...initial, activeId: "b" });
  flush();
  fireEvent.change(control, { target: { checked: true } });
  await vi.waitFor(() =>
    expect(bridge.command).toHaveBeenCalledWith(
      {
        kind: "setOrchestration",
        spaceId: "a",
        enabled: true,
        expectedRevision: 2,
        activationEpoch: 2,
      },
      stamp,
    ),
  );
  update({ ...initial, activeId: "b", spaces: [beta] });
  flush();
  expect(view.queryByRole("switch")).toBeNull();
  fireEvent.change(view.getByRole("combobox"), { target: { value: "b" } });
  expect(
    (
      (await view.findByRole("switch", {
        name: "Agent Orchestration for Beta",
      })) as HTMLInputElement
    ).disabled,
  ).toBe(true);
  expect(bridge.snapshot).not.toHaveBeenCalled();
});

it("loads a restricted desktop snapshot and surfaces conflicts without retrying", async () => {
  bridge.remote = false;
  bridge.snapshot.mockResolvedValue(initial);
  bridge.command.mockRejectedValueOnce(new Error("stale_context"));
  const view = render(() => <AgentOrchestrationSection />);
  const control = await view.findByRole("switch", {
    name: "Agent Orchestration for Alpha",
  });
  expect(bridge.snapshot).toHaveBeenCalledWith(
    "orchestration_settings_snapshot",
  );
  fireEvent.change(control, { target: { checked: true } });
  expect(await view.findByText(/stale_context/)).toBeTruthy();
  expect(bridge.command).toHaveBeenCalledTimes(1);
});
