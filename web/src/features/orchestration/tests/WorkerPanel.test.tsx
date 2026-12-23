import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { createSignal, flush, onCleanup, Show } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import WorkerPanel, {
  type WorkerPanelProps,
  type WorkerRequest,
  type WorkerResult,
} from "../WorkerPanel";
import { DISPLAY_FIELDS, HOST_KEYS, refuseUnknown } from "./hostMember";

const topics = vi.hoisted(() => ({
  names: [] as string[],
  value: (() => undefined) as () => unknown,
  publish: (_value: unknown) => {},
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
  enabledAgentProfiles: () =>
    [
      ["Claude", "claude --full"],
      ["Codex", "codex --safe"],
      ["Antigravity", "agy"],
      ["OpenCode", "opencode"],
    ].map(([label, command]) => ({
      id: label.toLowerCase(),
      label,
      command,
      enabled: true,
      workspaceCommands: {},
    })),
}));

let boot = "";
let boots = 0;
beforeEach(() => {
  boot = `boot-${++boots}`;
  const [value, setValue] = createSignal<unknown>();
  topics.value = value;
  topics.publish = (next) => {
    setValue(next);
    flush();
  };
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const settle = async () => {
  await new Promise((resolve) => setTimeout(resolve));
  flush();
};

type Handle = (
  request: WorkerRequest,
) => WorkerResult | Promise<WorkerResult> | undefined;

async function mount(
  options: {
    initial?: WorkerResult;
    handle?: Handle;
    props?: Partial<WorkerPanelProps>;
  } = {},
) {
  const initial = options.initial ?? {
    runs: [],
    canStart: true,
    canManage: true,
  };
  const [id, change] = createSignal("A");
  const focus = vi.fn();
  const close = vi.fn();
  const send = vi.fn<(r: WorkerRequest) => Promise<WorkerResult>>(
    async (request) => {
      refuseUnknown(request);
      const custom = options.handle?.(request);
      if (custom !== undefined) return await custom;
      if (request.kind === "list") return initial;
      return { runs: initial.runs ?? [] };
    },
  );
  const view = render(() => (
    <WorkerPanel
      spaceId={id()}
      name={id()}
      activationEpoch={1}
      bootId={boot}
      send={send}
      focus={focus}
      close={close}
      {...options.props}
    />
  ));
  flush();
  await settle();
  return { view, send, focus, close, change, initial, id };
}

type Mounted = Awaited<ReturnType<typeof mount>>;

function openDraft(view: Mounted["view"]) {
  fireEvent.click(view.getByRole("tab", { name: "Coordinator" }));
  flush();
  const summary = view.getByText("Advanced");
  const details = summary.closest("details");
  fireEvent.click(summary);
  if (details && !details.open) {
    details.open = true;
    details.dispatchEvent(new Event("toggle"));
  }
  flush();
  fireEvent.click(view.getByRole("button", { name: "Start..." }));
  flush();
}

const kinds = (send: Mounted["send"]) =>
  send.mock.calls.map(([request]) => request.kind);

it("heads with the Space and uses the ARIA tab pattern without Refresh", async () => {
  const { view } = await mount();
  expect(view.getByText("Agents · A")).toBeTruthy();
  expect(view.queryByRole("button", { name: "Refresh" })).toBeNull();
  const tasks = view.getByRole("tab", { name: "Tasks" });
  const coordinator = view.getByRole("tab", { name: "Coordinator" });
  expect(tasks.getAttribute("aria-selected")).toBe("true");
  expect(coordinator.getAttribute("aria-selected")).toBe("false");
  fireEvent.click(coordinator);
  flush();
  expect(coordinator.getAttribute("aria-selected")).toBe("true");
  expect(view.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(
    coordinator.id,
  );
  fireEvent.keyDown(coordinator, { key: "ArrowLeft" });
  flush();
  expect(tasks.getAttribute("aria-selected")).toBe("true");
});

it("starts a coordinator in one click with the shown command and last agent", async () => {
  const initial: WorkerResult = {
    runs: [],
    canStart: true,
    canManage: true,
    lastProvider: "codex",
    approval: "ask",
    canSetApproval: true,
  };
  const { view, send, focus } = await mount({
    initial,
    handle: (request) =>
      request.kind === "startCoordinator"
        ? { runs: [], tabId: 12 }
        : request.kind === "list"
          ? initial
          : { runs: [] },
  });
  const agent = view.getByRole("combobox", {
    name: "Coordinator agent",
  }) as HTMLSelectElement;
  expect(agent.value).toBe("codex");
  expect(view.getByText(/Runs:/).parentElement?.textContent).toContain(
    "codex --safe",
  );
  fireEvent.click(view.getByRole("button", { name: "Start" }));
  await waitFor(() => expect(kinds(send)).toContain("startCoordinator"));
  const request = send.mock.calls.find(
    ([r]) => r.kind === "startCoordinator",
  )![0];
  expect(request).toMatchObject({
    kind: "startCoordinator",
    spaceId: "A",
    provider: "codex",
    command: "codex --safe",
    resume: false,
  });
  expect((request as { requestId: string }).requestId).toMatch(
    /^[0-9a-f]{32}$/,
  );
  await waitFor(() => expect(focus).toHaveBeenCalledWith(12));
});

it("uses the first available agent and adopts an open agent", async () => {
  const adopt = vi.fn();
  const { view } = await mount({
    initial: { runs: [], canStart: true },
    props: {
      agents: [
        { tabId: 7, pane: 3, title: "docs", name: "Claude", status: "idle" },
      ],
      adopt,
    },
  });
  const agent = view.getByRole("combobox", {
    name: "Coordinator agent",
  }) as HTMLSelectElement;
  expect(agent.value).toBe("claude");
  expect(view.getByText(/docs · Claude idle/)).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Let it use workers" }));
  expect(adopt).toHaveBeenCalledWith(7, 3);
});

it("adopts with the agent's pane and pastes into the tab the host answers with", async () => {
  const insert = vi.fn();
  const { view, send } = await mount({
    initial: { runs: [], canStart: true },
    props: {
      activePane: 99,
      insert,
      agents: [
        { tabId: 12, pane: 34, title: "lead", name: "Claude", status: "idle" },
      ],
    },
    handle: (request) =>
      request.kind === "bindCoordinator"
        ? { runs: [], tabId: 20, startText: "Use terax to split the job." }
        : undefined,
  });
  fireEvent.click(view.getByRole("button", { name: "Let it use workers" }));
  await waitFor(() => expect(kinds(send)).toContain("bindCoordinator"));
  expect(
    send.mock.calls.find(([r]) => r.kind === "bindCoordinator")![0],
  ).toMatchObject({ kind: "bindCoordinator", pane: 34, enable: true });
  await waitFor(() =>
    expect(insert).toHaveBeenCalledWith(20, "Use terax to split the job."),
  );
});

it("shows the reason and no start buttons without manage", async () => {
  const { view } = await mount({
    initial: { runs: [], canStart: false, canManage: false },
    props: { agents: [{ tabId: 7, pane: 3, name: "Claude", status: "idle" }] },
  });
  expect(view.getByText(/permission to manage this Space/)).toBeTruthy();
  expect(view.queryByRole("button", { name: "Start" })).toBeNull();
  expect(view.queryByRole("button", { name: "Let it use workers" })).toBeNull();
});

it("shows the approval mode as ask by default and sends setApproval once", async () => {
  const initial: WorkerResult = {
    runs: [],
    canStart: true,
    approval: "ask",
    canSetApproval: true,
    lastProvider: "claude",
  };
  let finish!: (result: WorkerResult) => void;
  const { view, send } = await mount({
    initial,
    handle: (request) =>
      request.kind === "setApproval"
        ? new Promise<WorkerResult>((resolve) => (finish = resolve))
        : request.kind === "list"
          ? initial
          : { runs: [] },
  });
  const mode = view.getByRole("combobox", {
    name: "Worker approval",
  }) as HTMLSelectElement;
  expect(mode.value).toBe("ask");
  expect(
    view.queryByText(
      "Workers start without asking, at most 3 at once, at your cost.",
    ),
  ).toBeNull();
  fireEvent.change(mode, { target: { value: "always" } });
  flush();
  expect(kinds(send).filter((kind) => kind === "setApproval")).toHaveLength(1);
  expect(
    view.getByText(
      "Workers start without asking, at most 3 at once, at your cost.",
    ),
  ).toBeTruthy();
  fireEvent.change(mode, { target: { value: "always" } });
  flush();
  expect(kinds(send).filter((kind) => kind === "setApproval")).toHaveLength(1);
  finish({ runs: [], approval: "always" });
  await settle();
  expect(mode.value).toBe("always");
  expect(
    view.getByText(
      "Workers start without asking, at most 3 at once, at your cost.",
    ),
  ).toBeTruthy();
  const request = send.mock.calls.find(([r]) => r.kind === "setApproval")![0];
  expect(request).toMatchObject({
    kind: "setApproval",
    mode: "always",
    spaceId: "A",
  });
});

it("returns the approval mode to the old value on an error", async () => {
  const initial: WorkerResult = {
    runs: [],
    canStart: true,
    approval: "ask",
    canSetApproval: true,
  };
  const { view, send } = await mount({
    initial,
    handle: (request) =>
      request.kind === "setApproval"
        ? Promise.reject(new Error("Cannot save team settings"))
        : request.kind === "list"
          ? initial
          : { runs: [] },
  });
  const mode = view.getByRole("combobox", {
    name: "Worker approval",
  }) as HTMLSelectElement;
  fireEvent.change(mode, { target: { value: "always" } });
  expect((await view.findByRole("alert")).textContent).toContain(
    "The team settings could not be saved.",
  );
  expect(mode.value).toBe("ask");
  expect(kinds(send).filter((kind) => kind === "setApproval")).toHaveLength(1);
});

it("shows the approval mode read-only without the right and absent on an old host", async () => {
  const readOnly = await mount({
    initial: {
      runs: [],
      canStart: true,
      approval: "ask",
      canSetApproval: false,
    },
  });
  expect(
    (
      readOnly.view.getByRole("combobox", {
        name: "Worker approval",
      }) as HTMLSelectElement
    ).disabled,
  ).toBe(true);
  cleanup();
  const old = await mount({ initial: { runs: [], canStart: true } });
  expect(
    old.view.queryByRole("combobox", { name: "Worker approval" }),
  ).toBeNull();
});

it("keeps the draft through closing and withdraws a late review", async () => {
  const [open, setOpen] = createSignal(true);
  let finishReserve!: (result: WorkerResult) => void;
  const send = vi.fn<(r: WorkerRequest) => Promise<WorkerResult>>(
    async (request) => {
      if (request.kind === "list") return { runs: [], canStart: true };
      if (request.kind === "reserve")
        return await new Promise<WorkerResult>(
          (resolve) => (finishReserve = resolve),
        );
      return { runs: [] };
    },
  );
  const view = render(() => (
    <Show when={open()}>
      <WorkerPanel
        spaceId="A"
        name="A"
        activationEpoch={1}
        bootId={boot}
        send={send}
        focus={vi.fn()}
        close={vi.fn()}
      />
    </Show>
  ));
  flush();
  await settle();
  openDraft(view);
  fireEvent.input(view.getByLabelText("Worker 1 brief"), {
    target: { value: "Do the part" },
  });
  fireEvent.input(view.getByLabelText("Worker 2 brief"), {
    target: { value: "Check the part" },
  });
  flush();
  fireEvent.click(view.getByRole("button", { name: "Review tasks" }));
  flush();
  const reserved = send.mock.calls.find(([r]) => r.kind === "reserve")![0] as {
    requestId: string;
  };
  setOpen(false);
  flush();
  finishReserve({ runs: [], approvalId: "late" });
  await settle();
  await waitFor(() =>
    expect(
      send.mock.calls.some(
        ([r]) => r.kind === "cancel" && r.approvalId === "late",
      ),
    ).toBe(true),
  );
  expect(send.mock.calls.find(([r]) => r.kind === "cancel")![0]).toMatchObject({
    kind: "cancel",
    requestId: reserved.requestId,
    approvalId: "late",
  });
  setOpen(true);
  flush();
  await settle();
  fireEvent.click(view.getByRole("tab", { name: "Coordinator" }));
  flush();
  expect(
    (view.getByLabelText("Worker 1 brief") as HTMLTextAreaElement).value,
  ).toBe("Do the part");
  expect(view.queryByText("Approve 2 workers")).toBeNull();
});

it("keeps one review per group and approves two fast clicks once", async () => {
  const initial: WorkerResult = { runs: [], canStart: true };
  let finishApprove!: (result: WorkerResult) => void;
  const { view, send } = await mount({
    initial,
    handle: (request) =>
      request.kind === "list"
        ? initial
        : request.kind === "reserve"
          ? { runs: [], approvalId: "ticket" }
          : request.kind === "approve"
            ? new Promise<WorkerResult>((resolve) => (finishApprove = resolve))
            : { runs: [] },
  });
  openDraft(view);
  fireEvent.input(view.getByLabelText("Worker 1 brief"), {
    target: { value: "One" },
  });
  fireEvent.input(view.getByLabelText("Worker 2 brief"), {
    target: { value: "Two" },
  });
  flush();
  fireEvent.click(view.getByRole("button", { name: "Review tasks" }));
  const approve = await view.findByRole("button", {
    name: "Approve 2 workers",
  });
  fireEvent.click(approve);
  fireEvent.click(approve);
  expect(kinds(send).filter((kind) => kind === "approve")).toHaveLength(1);
  const request = send.mock.calls.find(([r]) => r.kind === "approve")![0];
  expect(request).toMatchObject({
    kind: "approve",
    approvalId: "ticket",
    members: [{ brief: "One" }, { brief: "Two" }],
  });
  finishApprove({ runs: [] });
  await settle();
});

it("ignores a stale list reply after the Space changes", async () => {
  let finishA!: (result: WorkerResult) => void;
  const send = vi.fn<(r: WorkerRequest) => Promise<WorkerResult>>((request) => {
    if (request.kind !== "list") return Promise.resolve({ runs: [] });
    if (request.spaceId === "A")
      return new Promise<WorkerResult>((resolve) => (finishA = resolve));
    return Promise.resolve({
      runs: [
        {
          runId: "b1",
          tabName: "bee",
          status: "running",
          revision: 1,
          canTakeover: false,
        },
      ],
    });
  });
  const [id, change] = createSignal("A");
  const view = render(() => (
    <WorkerPanel
      spaceId={id()}
      name={id()}
      activationEpoch={1}
      bootId={boot}
      send={send}
      focus={vi.fn()}
      close={vi.fn()}
    />
  ));
  flush();
  change("B");
  flush();
  await settle();
  expect(view.getByText("bee")).toBeTruthy();
  finishA({
    runs: [
      {
        runId: "a1",
        tabName: "aye",
        status: "running",
        revision: 1,
        canTakeover: false,
      },
    ],
  });
  await settle();
  expect(view.queryByText("aye")).toBeNull();
  expect(view.getByText("bee")).toBeTruthy();
});

it("releases the workers topic when the Space is off and takes it again when on", async () => {
  await mount();
  expect(topics.names).toContain("workers:A");
  topics.publish({
    spaces: [{ id: "A", orchestration: { enabled: false } }],
  });
  flush();
  await settle();
  expect(topics.names).not.toContain("workers:A");
  topics.publish({
    spaces: [{ id: "A", orchestration: { enabled: true } }],
  });
  flush();
  await settle();
  expect(topics.names).toContain("workers:A");
});

it("shows runs and legacy coordinator fields from an old host", async () => {
  const { view } = await mount({
    initial: {
      runs: [
        {
          runId: "r1",
          tabName: "job",
          status: "running",
          revision: 1,
          canTakeover: false,
          provider: "claude",
        },
      ],
      canManage: true,
      mcp: true,
      coordinator: 4,
      coordinatorName: "lead",
      proposals: [
        {
          id: "p1",
          member: { provider: "claude", tabName: "backend", brief: "Do" },
        },
      ],
    },
  });
  expect(view.getByText("Coordinator · lead")).toBeTruthy();
  expect(view.getByText("job")).toBeTruthy();
});

it("reviews and approves a draft without the host's display fields", async () => {
  const { view, send } = await mount({
    handle: (request) =>
      request.kind === "reserve"
        ? {
            runs: [],
            approvalId: "ticket",
            members: request.members.map((m) => ({ ...m, ...DISPLAY_FIELDS })),
          }
        : undefined,
  });
  openDraft(view);
  for (const n of [1, 2])
    fireEvent.input(view.getByLabelText(`Worker ${n} brief`), {
      target: { value: `Part ${n}` },
    });
  flush();
  fireEvent.click(view.getByRole("button", { name: "Review tasks" }));
  fireEvent.click(
    await view.findByRole("button", { name: "Approve 2 workers" }),
  );
  await waitFor(() => expect(kinds(send)).toContain("approve"));
  for (const kind of ["reserve", "approve"]) {
    const request = send.mock.calls.find(([r]) => r.kind === kind)![0];
    for (const member of (request as { members: object[] }).members)
      expect(
        Object.keys(member).filter((key) => !HOST_KEYS.includes(key)),
      ).toEqual([]);
  }
});
