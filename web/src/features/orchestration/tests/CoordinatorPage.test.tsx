import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@solidjs/testing-library";
import { flush, onCleanup } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MISSING_NOTICE, TAKEN_OVER_NOTICE } from "../TaskRow";
import WorkerPanel, {
  type CoordinatorState,
  type WorkerPanelProps,
  type WorkerRequest,
  type WorkerResult,
} from "../WorkerPanel";

const topics = vi.hoisted(() => ({
  names: [] as string[],
  value: (() => undefined) as () => unknown,
}));
vi.mock("@/core/state", () => ({
  useTopic: (name: string) => {
    topics.names.push(name);
    onCleanup(() => topics.names.splice(topics.names.indexOf(name), 1));
    return {
      get value() {
        return topics.value();
      },
    };
  },
}));
vi.mock("@/features/agents", () => ({
  agentSettings: () => undefined,
  enabledAgentProfiles: () => [
    {
      id: "claude",
      label: "Claude",
      command: "claude --full",
      enabled: true,
      workspaceCommands: {},
    },
    {
      id: "codex",
      label: "Codex",
      command: "codex --safe",
      enabled: true,
      workspaceCommands: {},
    },
  ],
}));

let boot = "";
let boots = 0;
beforeEach(() => {
  boot = `boot-${++boots}`;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const settle = async () => {
  await new Promise((resolve) => setTimeout(resolve));
  flush();
};

type Handle = (
  request: WorkerRequest,
) => WorkerResult | Promise<WorkerResult> | undefined;

async function mount(options: {
  initial: WorkerResult;
  handle?: Handle;
  props?: Partial<WorkerPanelProps>;
}) {
  const send = vi.fn<(r: WorkerRequest) => Promise<WorkerResult>>(
    async (request) => {
      const custom = options.handle?.(request);
      if (custom !== undefined) return await custom;
      if (request.kind === "list") return options.initial;
      return { runs: options.initial.runs ?? [] };
    },
  );
  const focus = vi.fn();
  const view = render(() => (
    <WorkerPanel
      spaceId="A"
      name="A"
      activationEpoch={1}
      bootId={boot}
      send={send}
      focus={focus}
      close={vi.fn()}
      {...options.props}
    />
  ));
  flush();
  await settle();
  fireEvent.click(view.getByRole("tab", { name: "Coordinator" }));
  flush();
  await settle();
  return { view, send, focus };
}

type Mounted = Awaited<ReturnType<typeof mount>>;
const kinds = (send: Mounted["send"]) =>
  send.mock.calls.map(([request]) => request.kind);

async function openMore(view: Mounted["view"]) {
  fireEvent.click(view.getByRole("button", { name: "More: coordinator" }));
  flush();
  await screen.findByRole("menu", { name: "More: coordinator" });
}

async function pickMore(name: string) {
  fireEvent.click(await screen.findByRole("menuitem", { name }));
  flush();
}

const runningState = {
  state: "running" as const,
  name: "lead",
  provider: "claude",
  tabId: 9,
  startedAt: Date.now() - 25 * 60_000,
  canStop: true,
};

it("shows coordinator state, stops once after asking, and says workers keep running", async () => {
  const initial: WorkerResult = {
    runs: [],
    canStart: true,
    canManage: true,
    coordinatorState: runningState,
  };
  const { view, send, focus } = await mount({
    initial,
    handle: (request) =>
      request.kind === "list"
        ? initial
        : request.kind === "stopCoordinator"
          ? { runs: [] }
          : { runs: [] },
  });
  expect(view.getByText(/lead · running/)).toBeTruthy();
  expect(view.getByText(/25 min/)).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Open tab" }));
  expect(focus).toHaveBeenCalledWith(9);
  await openMore(view);
  await pickMore("Stop...");
  expect(kinds(send)).not.toContain("stopCoordinator");
  const group = view.getByRole("group", { name: "Confirm stop coordinator" });
  expect(group.textContent).toContain("workers keep running");
  fireEvent.click(view.getByRole("button", { name: "Cancel" }));
  flush();
  expect(
    view.queryByRole("group", { name: "Confirm stop coordinator" }),
  ).toBeNull();
  expect(kinds(send)).not.toContain("stopCoordinator");
  await openMore(view);
  await pickMore("Stop...");
  const confirm = view.getByRole("button", { name: "Confirm stop" });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  await waitFor(() => expect(kinds(send)).toContain("stopCoordinator"));
  await settle();
  const stops = send.mock.calls.filter(([r]) => r.kind === "stopCoordinator");
  expect(stops).toHaveLength(1);
  expect(stops[0][0]).toMatchObject({ kind: "stopCoordinator", tabId: 9 });
});

it("asks once before replacing and then stops and starts a new coordinator", async () => {
  const initial: WorkerResult = {
    runs: [],
    canStart: true,
    canManage: true,
    coordinatorState: runningState,
  };
  const { view, send, focus } = await mount({
    initial,
    handle: (request) =>
      request.kind === "list"
        ? initial
        : request.kind === "startCoordinator"
          ? { runs: [], tabId: 12 }
          : { runs: [] },
  });
  await openMore(view);
  await pickMore("Replace...");
  expect(kinds(send)).not.toContain("stopCoordinator");
  expect(kinds(send)).not.toContain("startCoordinator");
  const group = view.getByRole("group", {
    name: "Confirm replace coordinator",
  });
  expect(group.textContent).toContain("workers keep running");
  fireEvent.click(view.getByRole("button", { name: "Confirm replace" }));
  await waitFor(() => expect(kinds(send)).toContain("startCoordinator"));
  await settle();
  const order = kinds(send);
  expect(order.indexOf("stopCoordinator")).toBeLessThan(
    order.indexOf("startCoordinator"),
  );
  expect(
    send.mock.calls.find(([r]) => r.kind === "startCoordinator")![0],
  ).toMatchObject({
    kind: "startCoordinator",
    provider: "claude",
    command: "claude --full",
    resume: false,
  });
  await waitFor(() => expect(focus).toHaveBeenCalledWith(12));
});

it("unbinds a hand-bound or legacy coordinator", async () => {
  const legacy: WorkerResult = {
    runs: [],
    canManage: true,
    mcp: true,
    coordinator: 4,
    coordinatorName: "lead",
  };
  const old = await mount({ initial: legacy });
  expect(old.view.getByText("Coordinator · lead")).toBeTruthy();
  fireEvent.click(old.view.getByRole("button", { name: "More: coordinator" }));
  flush();
  await pickMore("Unbind");
  await waitFor(() => expect(kinds(old.send)).toContain("bindCoordinator"));
  expect(
    old.send.mock.calls.find(([r]) => r.kind === "bindCoordinator")![0],
  ).toMatchObject({ kind: "bindCoordinator", pane: null });
  cleanup();
  const hand = await mount({
    initial: {
      runs: [],
      canManage: true,
      coordinatorState: { ...runningState, canStop: false, byHand: true },
    },
  });
  fireEvent.click(hand.view.getByRole("button", { name: "More: coordinator" }));
  flush();
  await pickMore("Unbind");
  await waitFor(() => expect(kinds(hand.send)).toContain("bindCoordinator"));
});

it("resumes an ended coordinator", async () => {
  const initial: WorkerResult = {
    runs: [],
    canManage: true,
    coordinatorState: {
      state: "ended",
      name: "lead",
      provider: "claude",
      startedAt: Date.now() - 60_000,
      canResume: true,
    },
  };
  const { view, send } = await mount({
    initial,
    handle: (request) =>
      request.kind === "list"
        ? initial
        : request.kind === "startCoordinator"
          ? { runs: [], tabId: 20 }
          : { runs: [] },
  });
  fireEvent.click(view.getByRole("button", { name: "Resume" }));
  await waitFor(() => expect(kinds(send)).toContain("startCoordinator"));
  expect(
    send.mock.calls.find(([r]) => r.kind === "startCoordinator")![0],
  ).toMatchObject({
    kind: "startCoordinator",
    provider: "claude",
    command: "claude --full",
    resume: true,
  });
});

it("says on Resume that workers from before stay in Tasks only while some run", async () => {
  const ended = {
    state: "ended" as const,
    name: "lead",
    provider: "claude",
    startedAt: Date.now() - 60_000,
    canResume: true,
  };
  const idle = await mount({
    initial: { runs: [], canManage: true, coordinatorState: ended },
  });
  expect(idle.view.queryByText(/not picked up again/)).toBeNull();
  cleanup();
  const running = await mount({
    initial: {
      runs: [
        {
          runId: "r1",
          tabName: "job",
          status: "running",
          revision: 1,
          canTakeover: false,
        },
      ],
      canManage: true,
      coordinatorState: ended,
    },
  });
  expect(
    running.view.getByText(
      "Workers still running from before are not picked up again and stay in Tasks.",
    ),
  ).toBeTruthy();
  cleanup();
  const done = await mount({
    initial: {
      runs: [
        {
          runId: "r2",
          tabName: "done-job",
          status: "complete",
          revision: 1,
          canTakeover: false,
        },
      ],
      canManage: true,
      coordinatorState: ended,
    },
  });
  expect(done.view.queryByText(/not picked up again/)).toBeNull();
});

it("offers a manual paste with a copy button", async () => {
  const initial: WorkerResult = {
    runs: [],
    canManage: true,
    coordinatorState: {
      state: "ended",
      name: "lead",
      provider: "pi",
      startedAt: Date.now() - 60_000,
      canResume: false,
      paste: "Wait for the person's task.",
    },
  };
  const { view } = await mount({ initial });
  expect(view.getByText("Wait for the person's task.")).toBeTruthy();
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  fireEvent.click(view.getByRole("button", { name: "Copy" }));
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledWith("Wait for the person's task."),
  );
});

it("copies the start text and opens the coordinator's tab with one button", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  const running = (pasteState?: "typing"): WorkerResult => ({
    runs: [],
    canManage: true,
    coordinatorState: {
      state: "running",
      name: "lead",
      provider: "freebuff",
      tabId: 5,
      paste: "Wait for the person's task.",
      pasteState,
    },
  });
  const typing = await mount({ initial: running("typing") });
  expect(
    typing.view.queryByRole("button", { name: "Copy & open tab" }),
  ).toBeNull();
  expect(typing.view.getByRole("button", { name: "Open tab" })).toBeTruthy();
  cleanup();

  const { view, focus } = await mount({ initial: running() });
  expect(view.queryByRole("button", { name: "Open tab" })).toBeNull();
  expect(
    view.getByText(/^Copy the start text, then .* and Enter in "lead"\.$/),
  ).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Copy & open tab" }));
  await waitFor(() => expect(focus).toHaveBeenCalledWith(5));
  expect(writeText).toHaveBeenCalledWith("Wait for the person's task.");
});

it("shows the same paste state lines for the coordinator start text", async () => {
  const lines: Record<string, string> = {
    typing: "Terax is giving this agent its task. Do not type there yet.",
    not_ready:
      "The agent was not ready for text in time. Copy the task and paste it.",
    question:
      "The agent seems to ask something first. Answer it, then paste the task.",
    typed:
      "You typed in this terminal, so Terax stopped. Paste the task when you are ready.",
    pasted:
      "The task may already be in the terminal. Check it there, then press Enter.",
  };
  for (const state of Object.keys(lines)) {
    const { view } = await mount({
      initial: {
        runs: [],
        canManage: true,
        coordinatorState: {
          state: "ended",
          name: "lead",
          provider: "pi",
          startedAt: Date.now() - 60_000,
          canResume: false,
          paste: "Wait for the person's task.",
          pasteState: state as never,
        },
      },
    });
    expect(view.getByText(lines[state])).toBeTruthy();
    cleanup();
  }
  for (const pasteState of [undefined, "sideways"]) {
    const { view } = await mount({
      initial: {
        runs: [],
        canManage: true,
        coordinatorState: {
          state: "ended",
          name: "lead",
          provider: "pi",
          startedAt: Date.now() - 60_000,
          canResume: false,
          paste: "Wait for the person's task.",
          ...(pasteState ? { pasteState: pasteState as never } : {}),
        },
      },
    });
    expect(view.getByText("Wait for the person's task.")).toBeTruthy();
    for (const line of Object.values(lines))
      expect(view.queryByText(line)).toBeNull();
    cleanup();
  }
});

it("puts the approval mode at the top and shows the allowed line with End in both pages", async () => {
  const initial: WorkerResult = {
    runs: [],
    canStart: true,
    canManage: true,
    approval: "always",
    canSetApproval: true,
    allowed: {
      atOnce: 3,
      total: 10,
      used: 2,
      providers: ["claude", "codex"],
    },
    canAllow: true,
    coordinatorState: runningState,
  };
  const { view, send } = await mount({ initial });
  const mode = view.getByRole("combobox", {
    name: "Worker approval",
  }) as HTMLSelectElement;
  expect(mode.value).toBe("always");
  expect(
    view.getByText(
      "Workers start without asking, at most 3 at once, at your cost.",
    ),
  ).toBeTruthy();
  expect(mode.closest("details")).toBeNull();
  expect(
    view.getByText(
      "Allowed for this session: Claude and Codex, 3 at once, 2 of 10 used.",
    ),
  ).toBeTruthy();
  expect(view.getByRole("button", { name: "End" })).toBeTruthy();
  fireEvent.click(view.getByRole("tab", { name: "Tasks" }));
  flush();
  expect(
    view.getByText(
      "Allowed for this session: Claude and Codex, 3 at once, 2 of 10 used.",
    ),
  ).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "End" }));
  await waitFor(() => expect(kinds(send)).toContain("endAllow"));
});

it("keeps Advanced closed, then holds model, start text, bind, commands and Team settings", async () => {
  const team = {
    revision: 7,
    instructions: "",
    skills: [],
    shared: [],
    roles: [],
    mcp: true,
    coordinator: { provider: "claude", model: "opus", instructions: "Wait" },
  };
  const initial: WorkerResult = {
    runs: [],
    canStart: true,
    canManage: true,
    mcp: true,
    coordinatorState: runningState,
  };
  const { view, send } = await mount({
    initial,
    props: { activePane: 4 },
    handle: (request) =>
      request.kind === "list"
        ? initial
        : request.kind === "settings" || request.kind === "saveSettings"
          ? { runs: [], canManage: true, mcp: true, team }
          : { runs: [] },
  });
  const summary = view.getByText("Advanced");
  const details = summary.closest("details")!;
  expect(details.open).toBe(false);
  fireEvent.click(summary);
  if (!details.open) {
    details.open = true;
    details.dispatchEvent(new Event("toggle"));
  }
  flush();
  await settle();
  expect(view.getByText("Agent commands (CLI and MCP)")).toBeTruthy();
  expect(view.getByText("On")).toBeTruthy();
  expect(
    (view.getByLabelText("Coordinator model") as HTMLInputElement).value,
  ).toBe("opus");
  expect((view.getByLabelText("Start text") as HTMLTextAreaElement).value).toBe(
    "Wait",
  );
  fireEvent.click(view.getByRole("button", { name: "Use current terminal" }));
  await waitFor(() => expect(kinds(send)).toContain("bindCoordinator"));
  expect(
    send.mock.calls.find(([r]) => r.kind === "bindCoordinator")![0],
  ).toMatchObject({ kind: "bindCoordinator", pane: 4 });
  await settle();
  fireEvent.click(view.getByRole("button", { name: "Edit" }));
  await settle();
  expect(view.getByText("Team settings")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(kinds(send)).toContain("saveSettings"));
  expect(
    send.mock.calls.find(([r]) => r.kind === "saveSettings")![0],
  ).toMatchObject({
    kind: "saveSettings",
    team: {
      coordinator: { provider: "claude", model: "opus", instructions: "Wait" },
    },
  });
});

it("leaves the size of the agent select to panelControls.css", async () => {
  const { view } = await mount({
    initial: { runs: [], canStart: true, lastProvider: "claude" },
  });
  const select = view.getByRole("combobox", { name: "Coordinator agent" });
  expect(select.className).not.toMatch(/pointer-coarse|text-xs|p-2/);
});

it("shows no approval mode on an old host", async () => {
  const { view } = await mount({
    initial: {
      runs: [],
      canManage: true,
      coordinator: 4,
      coordinatorName: "lead",
    },
  });
  expect(view.queryByRole("combobox", { name: "Worker approval" })).toBeNull();
});

it("shows one reach notice for the coordinator in its state and none while waiting", async () => {
  const open = (patch: Partial<CoordinatorState>) =>
    mount({
      initial: {
        runs: [],
        canManage: true,
        coordinatorState: {
          ...runningState,
          provider: "codex",
          ...patch,
        },
      },
    });
  const stopped = await open({ reach: "stopped_early" });
  expect(
    stopped.view.getByText(
      "Codex stopped right after it started. Its terminal shows why; an update may help.",
    ),
  ).toBeTruthy();
  cleanup();
  const missing = await open({ reach: "missing" });
  const line = missing.view.getByText(MISSING_NOTICE);
  expect(line.getAttribute("role")).toBe("status");
  expect(line.getAttribute("aria-live")).toBe("polite");
  expect(line.className).toContain("break-words");
  cleanup();
  const taken = await open({
    reach: "missing",
    byHand: true,
    canStop: false,
  });
  expect(taken.view.getByText(TAKEN_OVER_NOTICE)).toBeTruthy();
  expect(taken.view.queryByText(MISSING_NOTICE)).toBeNull();
  expect(taken.view.getAllByRole("status")).toHaveLength(1);
  cleanup();
  for (const reach of ["waiting", "connected"] as const) {
    const quiet = await open({ reach });
    expect(quiet.view.queryByText(MISSING_NOTICE)).toBeNull();
    expect(quiet.view.queryByText(TAKEN_OVER_NOTICE)).toBeNull();
    expect(quiet.view.queryByText(/stopped right after it started/)).toBeNull();
    cleanup();
  }
  const unknown = await open({});
  expect(unknown.view.queryByText(MISSING_NOTICE)).toBeNull();
  expect(unknown.view.queryByText(TAKEN_OVER_NOTICE)).toBeNull();
});
