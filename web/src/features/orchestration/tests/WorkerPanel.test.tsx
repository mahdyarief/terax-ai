import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { createSignal, flush, onCleanup, Show } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import WorkerPanel, {
  type WorkerRequest,
  type WorkerResult,
} from "../WorkerPanel";

type WorkersTopic = { activationEpoch: number; revision: number };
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
  useStateStreamToken: () => () => undefined,
}));
// Drafts outlive a panel, so every test is its own Terax run.
let boot = "";
let boots = 0;
beforeEach(() => {
  boot = `boot-${++boots}`;
  const [value, setValue] = createSignal<WorkersTopic>();
  topics.value = value;
  topics.publish = (next) => {
    setValue(next as WorkersTopic);
    flush();
  };
});
const publish = (revision: number, activationEpoch = 1) =>
  topics.publish({ activationEpoch, revision });
const settle = async () => {
  await new Promise((resolve) => setTimeout(resolve));
  flush();
};
// A fixed list: the real one arrives from the host's settings topic.
vi.mock("@/features/agents", () => ({
  agentSettings: () => undefined,
  enabledAgentProfiles: () =>
    ["Claude", "Codex", "Antigravity", "OpenCode"].map((label) => ({
      id: label.toLowerCase(),
      label,
    })),
}));

afterEach(cleanup);
function setup(options: { activePane?: number; initial?: WorkerResult } = {}) {
  const [id, change] = createSignal("A");
  const send = vi
    .fn<(r: WorkerRequest) => Promise<WorkerResult>>()
    .mockResolvedValue(options.initial ?? { approvalId: "ticket", runs: [] });
  const view = render(() => (
    <WorkerPanel
      spaceId={id()}
      name={id()}
      activationEpoch={1}
      bootId={boot}
      activePane={options.activePane}
      send={send}
      focus={vi.fn()}
      close={vi.fn()}
    />
  ));
  flush();
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "list", spaceId: "A" }),
  );
  if (!options.initial) send.mockClear();
  const briefs = () =>
    view.getAllByRole("textbox", {
      name: /brief/i,
    }) as HTMLTextAreaElement[];
  const fill = () =>
    briefs().forEach((input, i) => {
      fireEvent.input(input, { target: { value: `Task\n${i}` } });
      flush();
    });
  return { view, send, fill, change, briefs };
}
it("separates review from approval, retaining one id for uncertain retries", async () => {
  const { view, send, fill } = setup();
  await settle();
  fill();
  send.mockRejectedValueOnce(new Error("disconnected"));
  fireEvent.click(view.getByText("Review tasks"));
  await view.findByRole("alert");
  fireEvent.click(view.getByText("Review tasks"));
  const approve = await view.findByText("Approve 2 workers");
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
  expect(send.mock.calls[0][0]).toMatchObject({
    kind: "reserve",
    spaceId: "A",
    members: [{ brief: "Task\n0" }, { brief: "Task\n1" }],
  });
  send.mockResolvedValueOnce({ runs: [] });
  fireEvent.click(approve);
  await view.findByText("Review tasks");
  expect(send.mock.calls[2][0]).toMatchObject({
    kind: "approve",
    approvalId: "ticket",
    spaceId: "A",
  });
});
it("cannot approve A or see its briefs after switching to B", async () => {
  const { view, send, fill, change, briefs } = setup();
  await settle();
  fill();
  fireEvent.click(view.getByText("Review tasks"));
  await view.findByText("Approve 2 workers");
  change("B");
  flush();
  expect(view.queryByText("Approve 2 workers")).toBeNull();
  expect(briefs()[0].value).toBe("");
  expect(kinds(send).sort()).toEqual(["cancel", "list", "reserve"]);
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "cancel", spaceId: "A" }),
  );
  // Back in A the text is there, the approval is not.
  change("A");
  flush();
  expect(briefs().map((b) => b.value)).toEqual(["Task\n0", "Task\n1"]);
  expect(view.queryByText("Approve 2 workers")).toBeNull();
});

it("retries lost approval replies with the same ticket and exact task text", async () => {
  const { view, send, fill } = setup();
  await settle();
  fill();
  fireEvent.click(view.getByText("Review tasks"));
  const approve = await view.findByText("Approve 2 workers");
  send.mockRejectedValueOnce(new Error("lost reply"));
  fireEvent.click(approve);
  await view.findByRole("alert");
  expect(send.mock.calls[2][0]).toMatchObject({ kind: "list" });
  fireEvent.click(approve);
  await view.findByText("Review tasks");
  expect(send.mock.calls[1]).toEqual(send.mock.calls[3]);
  expect(send.mock.calls[1][0]).toMatchObject({
    kind: "approve",
    approvalId: "ticket",
    members: [{ brief: "Task\n0" }, { brief: "Task\n1" }],
  });
  expect(send.mock.calls.filter(([r]) => r.kind === "approve")).toHaveLength(2);
});

it("refreshes runs on demand", async () => {
  const { view, send } = setup();
  send.mockResolvedValueOnce({
    runs: [
      {
        runId: "r1",
        tabName: "implement",
        status: "running",
        revision: 1,
        canTakeover: false,
      },
    ],
  });
  fireEvent.click(view.getByRole("button", { name: "Refresh" }));
  await view.findByText("implement · running");
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0]).toMatchObject({ kind: "list", spaceId: "A" });
});

it("keeps the approve diagnostic and briefs, lists runs once, and lets the user edit the stale draft", async () => {
  const { view, send, fill, briefs } = setup();
  await settle();
  fill();
  fireEvent.click(view.getByText("Review tasks"));
  const approve = await view.findByText("Approve 2 workers");
  const reserved = send.mock.calls[0][0];
  send.mockRejectedValueOnce(new Error("launch interrupted"));
  send.mockResolvedValueOnce({
    runs: [
      {
        runId: "r1",
        tabName: "implement",
        status: "running",
        revision: 1,
        canTakeover: false,
      },
    ],
  });
  fireEvent.click(approve);
  expect((await view.findByRole("alert")).textContent).toContain(
    "launch interrupted",
  );
  await view.findByText("implement · running");
  expect(send.mock.calls.map(([r]) => r.kind)).toEqual([
    "reserve",
    "approve",
    "list",
  ]);
  expect(view.getByText("Approve 2 workers")).toBeTruthy();
  expect(briefs().map((t) => t.value)).toEqual(["Task\n0", "Task\n1"]);

  fireEvent.click(view.getByText("Edit draft"));
  flush();
  expect(view.queryByText("Approve 2 workers")).toBeNull();
  expect(view.queryByRole("alert")).toBeNull();
  expect(send).toHaveBeenCalledTimes(4);
  expect(send.mock.calls[3][0]).toMatchObject({
    kind: "cancel",
    approvalId: "ticket",
    requestId: (reserved as { requestId: string }).requestId,
  });
  const first = briefs()[0];
  expect(first.readOnly).toBe(false);
  fireEvent.input(first, { target: { value: "Edited 0" } });
  flush();
  fireEvent.click(view.getByText("Review tasks"));
  await view.findByText("Approve 2 workers");
  const next = send.mock.calls[4][0];
  expect(next).toMatchObject({
    kind: "reserve",
    members: [{ brief: "Edited 0" }, { brief: "Task\n1" }],
  });
  if (next.kind !== "reserve" || reserved.kind !== "reserve")
    throw new Error("Expected reservations");
  expect(next.requestId).not.toBe(reserved.requestId);
});

it("ignores a stale list reply that resolves after a newer request", async () => {
  let resolveInitial!: (result: WorkerResult) => void;
  const send = vi
    .fn<(r: WorkerRequest) => Promise<WorkerResult>>()
    .mockImplementationOnce(
      () => new Promise<WorkerResult>((r) => (resolveInitial = r)),
    )
    .mockResolvedValue({ runs: [] });
  const view = render(() => (
    <WorkerPanel
      spaceId="A"
      name="A"
      activationEpoch={1}
      bootId={boot}
      send={send}
      focus={vi.fn()}
      close={vi.fn()}
    />
  ));
  flush();
  send.mockResolvedValueOnce({
    runs: [
      {
        runId: "fresh",
        tabName: "review",
        status: "running",
        revision: 1,
        canTakeover: false,
      },
    ],
  });
  fireEvent.click(view.getByRole("button", { name: "Refresh" }));
  await view.findByText("review · running");
  resolveInitial({
    runs: [
      {
        runId: "old",
        tabName: "implement",
        status: "done",
        revision: 1,
        canTakeover: false,
      },
    ],
  });
  await Promise.resolve();
  await Promise.resolve();
  flush();
  expect(view.queryByText("implement · done")).toBeNull();
  expect(view.getByText("review · running")).toBeTruthy();
});

it("prevents duplicated submissions while a request is in flight", async () => {
  const { view, send, fill } = setup();
  fill();
  let resolveReserve!: (result: WorkerResult) => void;
  send.mockImplementationOnce(
    () => new Promise<WorkerResult>((r) => (resolveReserve = r)),
  );
  const review = view.getByText("Review tasks");
  fireEvent.click(review);
  fireEvent.click(review);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0]).toMatchObject({ kind: "reserve" });
  resolveReserve({ approvalId: "ticket", runs: [] });
  const approve = await view.findByText("Approve 2 workers");
  fireEvent.click(approve);
  fireEvent.click(approve);
  expect(send.mock.calls.filter(([r]) => r.kind === "approve")).toHaveLength(1);
});

it("adds up to three workers, removes them, and requires unique tab names", async () => {
  const { view, send, fill, briefs } = setup();
  fill();
  const add = view.getByRole("button", { name: "Add worker" });
  fireEvent.click(add);
  flush();
  const names = () =>
    [
      ...view.getAllByRole("textbox", { name: /tab name/i }),
    ] as HTMLInputElement[];
  expect(names().map((n) => n.value)).toEqual([
    "implement",
    "review",
    "worker-3",
  ]);
  expect(view.queryByRole("button", { name: "Add worker" })).toBeNull();
  const third = view.getByRole("textbox", {
    name: "Worker 3 brief",
  }) as HTMLTextAreaElement;
  fireEvent.input(third, { target: { value: "Task\n2" } });
  flush();

  fireEvent.input(names()[2], { target: { value: "implement" } });
  flush();
  expect(
    (view.getByRole("button", { name: "Review tasks" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(view.getByText("Each worker needs a unique tab name.")).toBeTruthy();

  fireEvent.input(names()[2], { target: { value: "extra" } });
  flush();
  fireEvent.click(view.getByRole("button", { name: "Review tasks" }));
  await view.findByText("Approve 3 workers");
  expect(send.mock.calls[0][0]).toMatchObject({
    kind: "reserve",
    members: [
      { tabName: "implement", brief: "Task\n0" },
      { tabName: "review", brief: "Task\n1" },
      { tabName: "extra", brief: "Task\n2" },
    ],
  });

  fireEvent.click(view.getByRole("button", { name: "Cancel" }));
  await view.findByText("Review tasks");
  fireEvent.click(view.getByRole("button", { name: "Remove worker 3" }));
  flush();
  expect(briefs()).toHaveLength(2);
});

it("allows two workers on the same provider", async () => {
  const { view, send, fill } = setup();
  const provider = view.getByRole("combobox", {
    name: "Worker 2 agent",
  }) as HTMLSelectElement;
  fireEvent.change(provider, { target: { value: "claude" } });
  flush();
  expect(provider.value).toBe("claude");
  fill();
  fireEvent.click(view.getByRole("button", { name: "Review tasks" }));
  await view.findByText("Approve 2 workers");
  expect(send.mock.calls[0][0]).toMatchObject({
    kind: "reserve",
    members: [
      { provider: "claude", tabName: "implement", brief: "Task\n0" },
      { provider: "claude", tabName: "review", brief: "Task\n1" },
    ],
  });
});

it("freezes worker fields while a request is in flight or under review", async () => {
  const { view, send, fill } = setup();
  fill();
  let resolveReserve!: (result: WorkerResult) => void;
  send.mockImplementationOnce(
    () => new Promise<WorkerResult>((r) => (resolveReserve = r)),
  );
  fireEvent.click(view.getByRole("button", { name: "Review tasks" }));
  flush();
  const name = view.getByRole("textbox", {
    name: "Worker 1 tab name",
  }) as HTMLInputElement;
  const provider = view.getByRole("combobox", {
    name: "Worker 1 agent",
  }) as HTMLSelectElement;
  const remove = view.getByRole("button", {
    name: "Remove worker 1",
  }) as HTMLButtonElement;
  expect(name.readOnly).toBe(true);
  expect(provider.disabled).toBe(true);
  expect(remove.disabled).toBe(true);
  resolveReserve({ approvalId: "ticket", runs: [] });
  await view.findByText("Approve 2 workers");
  expect(name.readOnly).toBe(true);
  expect(provider.disabled).toBe(true);
  expect(remove.disabled).toBe(true);
});

it("binds and unbinds the current terminal when MCP is available, refreshing the list", async () => {
  const send = vi
    .fn<(r: WorkerRequest) => Promise<WorkerResult>>()
    .mockResolvedValueOnce({ runs: [], canManage: true, mcp: true })
    .mockResolvedValueOnce({ runs: [] })
    .mockResolvedValueOnce({
      runs: [],
      canManage: true,
      mcp: true,
      coordinator: 4,
    });
  const view = render(() => (
    <WorkerPanel
      spaceId="A"
      name="A"
      activationEpoch={1}
      bootId={boot}
      activePane={4}
      send={send}
      focus={vi.fn()}
      close={vi.fn()}
    />
  ));
  flush();
  fireEvent.click(
    await view.findByRole("button", { name: "Bind current terminal" }),
  );
  await view.findByRole("button", { name: "Unbind coordinator" });
  expect(send.mock.calls[1][0]).toMatchObject({
    kind: "bindCoordinator",
    pane: 4,
    spaceId: "A",
  });
  expect(send.mock.calls[2][0]).toMatchObject({ kind: "list" });
  send
    .mockResolvedValueOnce({ runs: [] })
    .mockResolvedValueOnce({ runs: [], canManage: true, mcp: true });
  fireEvent.click(view.getByRole("button", { name: "Unbind coordinator" }));
  await view.findByRole("button", { name: "Bind current terminal" });
  expect(send.mock.calls[3][0]).toMatchObject({
    kind: "bindCoordinator",
    pane: null,
  });
  expect(send.mock.calls[4][0]).toMatchObject({ kind: "list" });
});

it("hides coordinator binding without manage access or MCP", () => {
  const notMcp = setup({
    activePane: 4,
    initial: { runs: [], canManage: true, mcp: false },
  });
  expect(
    notMcp.view.queryByRole("button", { name: "Bind current terminal" }),
  ).toBeNull();
  cleanup();
  const noAccess = setup({
    activePane: 4,
    initial: { runs: [], canManage: false, mcp: true },
  });
  expect(
    noAccess.view.queryByRole("button", { name: "Bind current terminal" }),
  ).toBeNull();
});

const propose = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `p${i + 1}`,
    member: {
      provider: "claude" as const,
      model: `opus-${i + 1}`,
      tabName: `job-${i + 1}`,
      brief: `Do part ${i + 1}`,
    },
  }));
const withProposals = (n: number, coordinator?: number): WorkerResult => ({
  runs: [],
  canManage: true,
  mcp: true,
  coordinator,
  proposals: propose(n),
});
const kinds = (send: ReturnType<typeof setup>["send"]) =>
  send.mock.calls.map(([r]) => r.kind);
const manualForm = (view: ReturnType<typeof setup>["view"]) =>
  view.getByText("Add workers manually").closest("details")!;

it("reviews three of four proposals with one claim, one reserve and one approve", async () => {
  const { view, send } = setup({ initial: withProposals(4, 4) });
  const members = propose(3).map((p) => p.member);
  const button = await view.findByRole("button", { name: "Review 3 workers" });
  expect(manualForm(view).open).toBe(false);
  send
    .mockResolvedValueOnce({ runs: [], members })
    .mockResolvedValueOnce({ runs: [], approvalId: "ticket" });
  fireEvent.click(button);
  fireEvent.click(button);
  const approve = await view.findByRole("button", {
    name: "Approve 3 workers",
  });
  expect(kinds(send)).toEqual(["list", "claimProposals", "reserve"]);
  expect(send.mock.calls[1][0]).toMatchObject({
    ids: ["p1", "p2", "p3"],
    spaceId: "A",
  });
  expect(send.mock.calls[2][0]).toMatchObject({ members });
  for (const m of members) {
    const text = view.getByRole("region", {
      name: `Review ${m.tabName}`,
    }).textContent;
    expect(text).toContain(`${m.tabName} · Claude · ${m.model}`);
    expect(text).toContain(m.brief);
  }
  expect(view.getByText(/job-4 · Claude/)).toBeTruthy();
  send.mockResolvedValueOnce({ runs: [] });
  fireEvent.click(approve);
  fireEvent.click(approve);
  await waitFor(() =>
    expect(view.queryByText("Approve 3 workers")).toBeNull(),
  );
  expect(kinds(send)).toEqual([
    "list",
    "claimProposals",
    "reserve",
    "approve",
  ]);
  expect(send.mock.calls[3][0]).toMatchObject({
    approvalId: "ticket",
    members,
  });
});

it("reviews one proposal alone and keeps the other listed", async () => {
  const { view, send } = setup({ initial: withProposals(2, 4) });
  send
    .mockResolvedValueOnce({ runs: [], members: [propose(2)[1].member] })
    .mockResolvedValueOnce({ runs: [], approvalId: "ticket" });
  fireEvent.click(
    await view.findByRole("button", { name: "Review only job-2" }),
  );
  await view.findByRole("button", { name: "Approve 1 worker" });
  expect(send.mock.calls[1][0]).toMatchObject({ ids: ["p2"] });
  expect(view.getByRole("button", { name: "Review 1 worker" })).toBeTruthy();
});

it("asks before replacing a typed draft", async () => {
  const { view, send, briefs, fill } = setup({ initial: withProposals(1) });
  const button = await view.findByRole("button", { name: "Review 1 worker" });
  fill();
  fireEvent.click(button);
  flush();
  expect(kinds(send)).toEqual(["list"]);
  fireEvent.click(view.getByRole("button", { name: "Keep draft" }));
  flush();
  expect(kinds(send)).toEqual(["list"]);
  expect(briefs().map((b) => b.value)).toEqual(["Task\n0", "Task\n1"]);
  fireEvent.click(button);
  flush();
  send
    .mockResolvedValueOnce({ runs: [], members: [propose(1)[0].member] })
    .mockResolvedValueOnce({ runs: [], approvalId: "ticket" });
  const replace = view.getByRole("button", { name: "Replace draft" });
  fireEvent.click(replace);
  fireEvent.click(replace);
  await view.findByRole("button", { name: "Approve 1 worker" });
  expect(kinds(send)).toEqual(["list", "claimProposals", "reserve"]);
});

it("leaves draft and proposals unchanged when a claim fails", async () => {
  const { view, send, briefs } = setup({ initial: withProposals(2) });
  const button = await view.findByRole("button", { name: "Review 2 workers" });
  send.mockRejectedValueOnce(new Error("expired"));
  fireEvent.click(button);
  expect((await view.findByRole("alert")).textContent).toContain("expired");
  expect(kinds(send)).toEqual(["list", "claimProposals"]);
  expect(view.getByText(/job-1 · Claude/)).toBeTruthy();
  expect(view.getByText(/job-2 · Claude/)).toBeTruthy();
  expect(briefs().map((b) => b.value)).toEqual(["", ""]);
});

it("opens the claimed draft for a retry when the reserve fails", async () => {
  const { view, send, briefs } = setup({ initial: withProposals(1, 4) });
  const button = await view.findByRole("button", { name: "Review 1 worker" });
  send
    .mockResolvedValueOnce({ runs: [], members: [propose(1)[0].member] })
    .mockRejectedValueOnce(new Error("worker limit"));
  fireEvent.click(button);
  await view.findByRole("alert");
  expect(manualForm(view).open).toBe(true);
  expect(briefs().map((b) => b.value)).toEqual(["Do part 1"]);
  send.mockResolvedValueOnce({ runs: [], approvalId: "ticket" });
  fireEvent.click(view.getByRole("button", { name: "Review tasks" }));
  await view.findByRole("button", { name: "Approve 1 worker" });
  expect(send.mock.calls[3][0]).toEqual(send.mock.calls[2][0]);
});

it("explains the flow without a coordinator and gives an example with one", async () => {
  const unbound = setup({ initial: { ...withProposals(0) } });
  await unbound.view.findByText(/Bind a terminal, then ask it/);
  expect(manualForm(unbound.view).open).toBe(true);
  cleanup();
  const { view } = setup({ initial: withProposals(0, 4) });
  await view.findByText(/Start two Opus workers/);
  expect(manualForm(view).open).toBe(false);
  fireEvent.click(view.getByText("Add workers manually"));
  flush();
  expect(manualForm(view).open).toBe(true);
});

it("sends an optional manual model and shows it before approval", async () => {
  const { view, send, fill } = setup();
  fill();
  const model = view.getByRole("textbox", { name: "Worker 1 model" });
  const review = view.getByRole("button", {
    name: "Review tasks",
  }) as HTMLButtonElement;
  fireEvent.input(model, { target: { value: "-bad" } });
  flush();
  expect(review.disabled).toBe(true);
  fireEvent.input(model, { target: { value: "opus" } });
  flush();
  fireEvent.click(review);
  await view.findByText("Approve 2 workers");
  const request = send.mock.calls[0][0];
  if (request.kind !== "reserve") throw new Error("Expected a reservation");
  expect(request.members.map((m) => m.model)).toEqual(["opus", undefined]);
  expect(
    view.getByRole("region", { name: "Review implement" }).textContent,
  ).toContain("implement · Claude · opus");
  expect(
    view.getByRole("region", { name: "Review review" }).textContent,
  ).toContain("CLI default model");
});

it("disables binding and proposal loading under review or while busy", async () => {
  const { view, fill } = setup({
    activePane: 4,
    initial: {
      approvalId: "ticket",
      runs: [],
      canManage: true,
      mcp: true,
      proposals: [
        {
          id: "p1",
          member: { provider: "claude", tabName: "reviewer", brief: "Check" },
        },
      ],
    },
  });
  await view.findByRole("button", { name: "Bind current terminal" });
  fill();
  fireEvent.click(view.getByRole("button", { name: "Review tasks" }));
  await view.findByText("Approve 2 workers");
  expect(
    (
      view.getByRole("button", {
        name: "Bind current terminal",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  expect(
    (
      view.getByRole("button", {
        name: "Review 1 worker",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
});

it("shows run provider, completion and report", async () => {
  const { view } = setup({
    initial: {
      runs: [
        {
          runId: "r1",
          tabName: "implement",
          status: "done",
          revision: 1,
          canTakeover: false,
          provider: "claude",
          complete: true,
          report: "All checks passed",
        },
      ],
    },
  });
  const row = await view.findByRole("button", { name: /implement · done/ });
  expect(row.textContent).toContain("Claude");
  expect(row.textContent).toContain("complete");
  expect(view.getByText("All checks passed")).toBeTruthy();
});

const stoppable = {
  runId: "r1",
  tabName: "implement",
  status: "running",
  revision: 3,
  canTakeover: false,
  canStop: true,
  provider: "claude",
};

it("shows Stop only when the host permits it, with role and no duplicate complete", async () => {
  const { view } = setup({
    initial: {
      runs: [
        {
          runId: "r0",
          tabName: "idle",
          status: "reported",
          revision: 1,
          canTakeover: false,
          role: null,
        },
        {
          runId: "r1",
          tabName: "review",
          status: "complete",
          revision: 2,
          canTakeover: false,
          canStop: true,
          provider: "codex",
          role: "reviewer",
          complete: true,
        },
      ],
    },
  });
  const row = await view.findByRole("button", { name: /review · complete/ });
  expect(view.queryByRole("button", { name: "Stop idle" })).toBeNull();
  expect(row.textContent).toContain("reviewer");
  expect(row.textContent).not.toContain("complete · complete");
  expect(view.getByRole("button", { name: "Stop review" })).toBeTruthy();
});

it("confirms a stop naming tab and provider, and Cancel sends nothing", async () => {
  const { view, send } = setup({ initial: { runs: [stoppable] } });
  await view.findByRole("button", { name: "Stop implement" });
  fireEvent.click(view.getByRole("button", { name: "Stop implement" }));
  flush();
  const group = view.getByRole("group", { name: "Confirm stop implement" });
  expect(group.textContent).toContain("implement");
  expect(group.textContent).toContain("Claude");
  expect(group.textContent).toContain("unsaved work");
  fireEvent.click(view.getByRole("button", { name: "Cancel" }));
  flush();
  expect(view.queryByRole("group", { name: "Confirm stop implement" })).toBeNull();
  expect(send.mock.calls.filter(([r]) => r.kind === "stopRun")).toHaveLength(0);
});

it("sends stopRun with the run revision and scope only after Confirm, once", async () => {
  const { view, send } = setup({ initial: { runs: [stoppable] } });
  let resolveStop!: (result: WorkerResult) => void;
  send.mockImplementationOnce(
    () => new Promise<WorkerResult>((r) => (resolveStop = r)),
  );
  fireEvent.click(
    await view.findByRole("button", { name: "Stop implement" }),
  );
  flush();
  fireEvent.click(view.getByRole("button", { name: "Stop implement" }));
  flush();
  expect(send.mock.calls.filter(([r]) => r.kind === "stopRun")).toHaveLength(0);
  const confirm = view.getByRole("button", { name: "Confirm stop" });
  fireEvent.click(confirm);
  fireEvent.click(confirm);
  const stops = send.mock.calls.filter(([r]) => r.kind === "stopRun");
  expect(stops).toHaveLength(1);
  expect(stops[0][0]).toMatchObject({
    kind: "stopRun",
    runId: "r1",
    revision: 3,
    spaceId: "A",
    activationEpoch: 1,
    bootId: boot,
  });
  resolveStop({ runs: [] });
  await waitFor(() =>
    expect(view.queryByText("implement · running")).toBeNull(),
  );
});

it("reports stop failures without removing the run or retrying", async () => {
  const { view, send } = setup({ initial: { runs: [stoppable] } });
  send.mockRejectedValueOnce(new Error("stop failed"));
  fireEvent.click(
    await view.findByRole("button", { name: "Stop implement" }),
  );
  flush();
  fireEvent.click(view.getByRole("button", { name: "Stop implement" }));
  flush();
  fireEvent.click(view.getByRole("button", { name: "Confirm stop" }));
  flush();
  expect((await view.findByRole("alert")).textContent).toContain("stop failed");
  await Promise.resolve();
  flush();
  expect(view.getByText(/implement · running/)).toBeTruthy();
  expect(send.mock.calls.filter(([r]) => r.kind === "stopRun")).toHaveLength(1);
});

it("clears a pending stop confirmation on refresh with a changed revision", async () => {
  const { view, send } = setup({ initial: { runs: [stoppable] } });
  fireEvent.click(
    await view.findByRole("button", { name: "Stop implement" }),
  );
  flush();
  expect(view.queryByText("Confirm stop")).toBeTruthy();
  send.mockResolvedValueOnce({
    runs: [{ ...stoppable, revision: 4 }],
  });
  fireEvent.click(view.getByRole("button", { name: "Refresh" }));
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Confirm stop" })).toBeNull(),
  );
  expect(
    send.mock.calls.filter(([r]) => r.kind === "stopRun"),
  ).toHaveLength(0);
});

it("clears a pending stop confirmation on workspace switch", async () => {
  const { view, change } = setup({ initial: { runs: [stoppable] } });
  fireEvent.click(
    await view.findByRole("button", { name: "Stop implement" }),
  );
  flush();
  expect(view.queryByText("Confirm stop")).toBeTruthy();
  change("B");
  flush();
  expect(view.queryByText("Confirm stop")).toBeNull();
});

it("shows the resolved command before approval and never sends it back", async () => {
  const { view, send } = setup({ initial: withProposals(1, 4) });
  const button = await view.findByRole("button", { name: "Review 1 worker" });
  const member = {
    ...propose(1)[0].member,
    provider: "antigravity",
    command: "agy --model opus-1",
  };
  send
    .mockResolvedValueOnce({ runs: [], members: [member] })
    .mockResolvedValueOnce({ runs: [], approvalId: "ticket" });
  fireEvent.click(button);
  const approve = await view.findByRole("button", { name: "Approve 1 worker" });
  const text = view.getByRole("region", { name: "Review job-1" }).textContent;
  expect(text).toContain("Antigravity");
  expect(text).toContain("agy --model opus-1");
  fireEvent.click(approve);
  await waitFor(() => expect(kinds(send)).toContain("approve"));
  for (const [request] of send.mock.calls.slice(2)) {
    if (request.kind !== "reserve" && request.kind !== "approve")
      throw new Error("Unexpected request");
    expect(request.members[0]).toMatchObject({ provider: "antigravity" });
    expect(request.members[0]).not.toHaveProperty("command");
  }
});

it.each([
  ["continues", "backend", "Continues the old conversation of backend."],
  ["new", undefined, "Starts a new conversation."],
] as const)("says that a follow-up %s and keeps its origin", async (conversation, previous, text) => {
  const { view, send } = setup({ initial: withProposals(1, 4) });
  const button = await view.findByRole("button", { name: "Review 1 worker" });
  const member = { ...propose(1)[0].member, origin: "run-1" };
  const shown = { ...member, command: "claude", conversation, previous };
  send
    .mockResolvedValueOnce({ runs: [], members: [member] })
    .mockResolvedValueOnce({ runs: [], approvalId: "ticket", members: [shown] });
  fireEvent.click(button);
  const approve = await view.findByRole("button", { name: "Approve 1 worker" });
  const region = view.getByRole("region", { name: "Review job-1" });
  expect(region.textContent).toContain(text);
  fireEvent.click(approve);
  await waitFor(() => expect(kinds(send)).toContain("approve"));
  const request = send.mock.calls
    .map(([sent]) => sent)
    .find((sent) => sent.kind === "approve");
  if (request?.kind !== "approve") throw new Error("Unexpected request");
  expect(request.members[0]).toMatchObject({ origin: "run-1" });
  expect(request.members[0]).not.toHaveProperty("conversation");
  expect(request.members[0]).not.toHaveProperty("previous");
});

it("shows the command returned for a manual review", async () => {
  const { view, send, fill } = setup();
  fill();
  send.mockResolvedValueOnce({
    runs: [],
    approvalId: "ticket",
    members: [
      { provider: "claude", tabName: "implement", brief: "", command: "cc -x" },
      { provider: "codex", tabName: "review", brief: "" },
    ],
  });
  fireEvent.click(view.getByRole("button", { name: "Review tasks" }));
  await view.findByText("Approve 2 workers");
  expect(
    view.getByRole("region", { name: "Review implement" }).textContent,
  ).toContain("cc -x");
});

it("offers the brief to copy only while a run waits for a paste", async () => {
  const run = {
    runId: "r1",
    tabName: "free",
    status: "waiting_paste",
    revision: 1,
    canTakeover: false,
    provider: "freebuff",
    brief: "Paste me\nexactly",
  };
  const { view, send } = setup({ initial: { runs: [run] } });
  await view.findByRole("button", { name: /free · waiting for you to paste/ });
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  try {
    fireEvent.click(view.getByRole("button", { name: "Copy brief" }));
    await view.findByRole("button", { name: "Copied" });
    expect(writeText).toHaveBeenCalledWith("Paste me\nexactly");
  } finally {
    vi.unstubAllGlobals();
  }
  expect(kinds(send)).toEqual(["list"]);
  send.mockResolvedValueOnce({ runs: [{ ...run, status: "running" }] });
  fireEvent.click(view.getByRole("button", { name: "Refresh" }));
  await view.findByRole("button", { name: /free · running/ });
  expect(view.queryByText(/Paste me/)).toBeNull();
});

it("ends the wait only for a run with a brief, once, and shows a refusal", async () => {
  const run = (runId: string, brief?: string) => ({
    runId,
    tabName: runId,
    status: "waiting_paste",
    revision: 4,
    canTakeover: false,
    brief,
  });
  const { view, send } = setup({
    initial: { runs: [run("viewer"), run("free", "Paste me")] },
  });
  await view.findByRole("button", { name: /free · waiting for you to paste/ });
  const pasted = view.getAllByRole("button", { name: "I pasted it" });
  expect(pasted).toHaveLength(1);

  send.mockRejectedValueOnce(new Error("stale_context"));
  fireEvent.click(pasted[0]);
  fireEvent.click(pasted[0]);
  expect((await view.findByRole("alert")).textContent).toContain(
    "stale_context",
  );
  expect(kinds(send)).toEqual(["list", "dismissBrief"]);
  expect(send).toHaveBeenLastCalledWith({
    spaceId: "A",
    activationEpoch: 1,
    bootId: boot,
    kind: "dismissBrief",
    runId: "free",
    revision: 4,
  });

  send.mockResolvedValueOnce({
    runs: [{ ...run("free"), status: "running" }],
  });
  fireEvent.click(view.getByRole("button", { name: "I pasted it" }));
  await view.findByRole("button", { name: /free · running/ });
  expect(view.queryByRole("button", { name: "I pasted it" })).toBeNull();
});

it("lists once per revision of its own epoch and shows proposals and stops without Refresh", async () => {
  const { view, send } = setup({ initial: withProposals(0, 4) });
  await settle();
  expect(topics.names).toEqual(["workers:A"]);
  send.mockResolvedValue({
    ...withProposals(1, 4),
    stops: [{ id: "s1", runId: "r1", tabName: "qa", provider: "codex" }],
  });
  publish(1);
  await view.findByRole("button", { name: "Review 1 worker" });
  expect(view.getByText(/qa \(codex\) · stop requested/)).toBeTruthy();
  expect(kinds(send)).toEqual(["list", "list"]);
  publish(1);
  publish(2, 9);
  await settle();
  expect(kinds(send)).toHaveLength(2);
  publish(2);
  await settle();
  expect(kinds(send)).toEqual(["list", "list", "list"]);
});

it("asks again for a list that got no answer, but not after a refusal", async () => {
  const { view, send } = setup({ initial: withProposals(0, 4) });
  await settle();
  vi.useFakeTimers();
  try {
    send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    publish(1);
    await vi.advanceTimersByTimeAsync(0);
    flush();
    expect(view.getByText(/Failed to fetch/)).toBeTruthy();
    send.mockResolvedValue(withProposals(1, 4));
    await vi.advanceTimersByTimeAsync(2000);
    flush();
    expect(view.getByRole("button", { name: "Review 1 worker" })).toBeTruthy();
    expect(view.queryByText(/Failed to fetch/)).toBeNull();
    expect(kinds(send)).toHaveLength(3);

    send.mockRejectedValueOnce({ code: "forbidden", message: "refused" });
    publish(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(kinds(send)).toHaveLength(4);
  } finally {
    vi.useRealTimers();
  }
});

it("does not list twice on open when the revision is already known", async () => {
  publish(5);
  const { send } = setup({ initial: { runs: [] } });
  await settle();
  expect(kinds(send)).toEqual(["list"]);
});

it("joins changes during a request into one list afterwards", async () => {
  const { view, send, fill } = setup({ initial: withProposals(0, 4) });
  await settle();
  fill();
  let reserve!: (result: WorkerResult) => void;
  send.mockImplementationOnce(() => new Promise((r) => (reserve = r)));
  fireEvent.click(view.getByRole("button", { name: "Review tasks" }));
  publish(1);
  publish(2);
  await settle();
  expect(kinds(send)).toEqual(["list", "reserve"]);
  reserve({ runs: [], approvalId: "ticket" });
  await view.findByText("Approve 2 workers");
  await settle();
  expect(kinds(send)).toEqual(["list", "reserve", "list"]);
});

it("joins changes during a list into one more list", async () => {
  const { send } = setup({ initial: { runs: [] } });
  await settle();
  let finish!: (result: WorkerResult) => void;
  send.mockImplementationOnce(() => new Promise((r) => (finish = r)));
  publish(1);
  publish(2);
  publish(3);
  await settle();
  expect(kinds(send)).toHaveLength(2);
  finish({ runs: [] });
  await settle();
  expect(kinds(send)).toHaveLength(3);
});

it("keeps the draft and an open approval through changes and a failed list", async () => {
  const { view, send, fill, briefs } = setup();
  await settle();
  fill();
  publish(1);
  await settle();
  expect(briefs().map((b) => b.value)).toEqual(["Task\n0", "Task\n1"]);
  fireEvent.click(view.getByText("Review tasks"));
  await view.findByText("Approve 2 workers");
  const before = send.mock.calls.length;
  send.mockRejectedValueOnce(new Error("offline"));
  publish(2);
  await settle();
  publish(3);
  await settle();
  expect(send.mock.calls).toHaveLength(before + 2);
  expect(view.queryByRole("alert")).toBeNull();
  expect(briefs().map((b) => b.value)).toEqual(["Task\n0", "Task\n1"]);
  send.mockResolvedValueOnce({ runs: [] });
  fireEvent.click(view.getByText("Approve 2 workers"));
  await view.findByText("Review tasks");
  expect(send.mock.calls.at(-1)?.[0]).toMatchObject({
    kind: "approve",
    approvalId: "ticket",
    members: [{ brief: "Task\n0" }, { brief: "Task\n1" }],
  });
});

it("keeps a typed worker message and drops an outdated stop question on a change", async () => {
  const { view, send } = setup({
    initial: { runs: [{ ...stoppable, canSend: true }] },
  });
  const message = (await view.findByRole("textbox", {
    name: "Message to implement",
  })) as HTMLTextAreaElement;
  fireEvent.input(message, { target: { value: "half typed" } });
  fireEvent.click(view.getByRole("button", { name: "Stop implement" }));
  flush();
  expect(view.getByRole("button", { name: "Confirm stop" })).toBeTruthy();
  send.mockResolvedValue({
    runs: [{ ...stoppable, canSend: true, revision: 4, report: "Halfway" }],
  });
  publish(1);
  await view.findByText("Halfway");
  expect(message.isConnected).toBe(true);
  expect(message.value).toBe("half typed");
  expect(view.queryByRole("button", { name: "Confirm stop" })).toBeNull();
});

it("drops the subscription on close and follows the Space", async () => {
  const { view, send, change } = setup();
  await settle();
  change("B");
  flush();
  expect(topics.names).toEqual(["workers:B"]);
  await settle();
  view.unmount();
  expect(topics.names).toEqual([]);
  send.mockClear();
  publish(7);
  await settle();
  expect(send).not.toHaveBeenCalled();
});

it("still loads the catalog when an action overtakes the first list", async () => {
  let first!: (result: WorkerResult) => void;
  const { view, send, fill } = setup();
  await settle();
  send.mockImplementationOnce(() => new Promise((r) => (first = r)));
  publish(1);
  fill();
  fireEvent.click(view.getByRole("button", { name: "Review tasks" }));
  await view.findByText("Approve 2 workers");
  send.mockResolvedValue(withProposals(1, 4));
  first({ runs: [] });
  await view.findByText(/job-1 · Claude/);
  expect(kinds(send)).toEqual(["list", "reserve", "list"]);
});

/** One Space whose panel can be closed and opened again. */
function reopenable() {
  const [open, setOpen] = createSignal(true);
  const send = vi
    .fn<(r: WorkerRequest) => Promise<WorkerResult>>()
    .mockResolvedValue(withProposals(1, 4));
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
  const toggle = (next: boolean) => {
    setOpen(next);
    flush();
  };
  flush();
  const values = () =>
    (
      view.getAllByRole("textbox", { name: /brief/i }) as HTMLTextAreaElement[]
    ).map((b) => b.value);
  return { view, send, values, toggle };
}
const claimed = { runs: [], members: [propose(1)[0].member] };

it("keeps a claim that lands after the panel closed", async () => {
  const { view, send, values, toggle } = reopenable();
  const button = await view.findByRole("button", { name: "Review 1 worker" });
  let land!: (result: WorkerResult) => void;
  send.mockImplementationOnce(() => new Promise((r) => (land = r)));
  fireEvent.click(button);
  toggle(false);
  toggle(true);
  // Nothing can be typed into the draft the claim is about to fill.
  expect(
    (view.getByLabelText("Worker 1 brief") as HTMLTextAreaElement).readOnly,
  ).toBe(true);
  land(claimed);
  await waitFor(() => expect(values()).toEqual(["Do part 1"]));
  await waitFor(() =>
    expect(kinds(send)).toEqual(["list", "claimProposals", "list"]),
  );
  expect(view.queryByRole("button", { name: /^Approve/ })).toBeNull();
});

it("withdraws a review whose panel closed and keeps its draft until approved", async () => {
  const { view, send, values, toggle } = reopenable();
  const button = await view.findByRole("button", { name: "Review 1 worker" });
  let reserved!: (result: WorkerResult) => void;
  send
    .mockResolvedValueOnce(claimed)
    .mockImplementationOnce(() => new Promise((r) => (reserved = r)));
  fireEvent.click(button);
  await waitFor(() => expect(kinds(send)).toContain("reserve"));
  toggle(false);
  reserved({ runs: [], approvalId: "late" });
  await waitFor(() =>
    expect(send.mock.lastCall?.[0]).toMatchObject({
      kind: "cancel",
      approvalId: "late",
    }),
  );
  toggle(true);
  await settle();
  expect(values()).toEqual(["Do part 1"]);
  send.mockResolvedValueOnce({ runs: [], approvalId: "next" });
  fireEvent.click(view.getByRole("button", { name: "Review tasks" }));
  const approve = await view.findByRole("button", { name: "Approve 1 worker" });
  // Closing during the launch neither cancels it nor keeps its draft.
  let launched!: (result: WorkerResult) => void;
  send.mockImplementationOnce(() => new Promise((r) => (launched = r)));
  fireEvent.click(approve);
  toggle(false);
  expect(send.mock.lastCall?.[0].kind).toBe("approve");
  launched({ runs: [] });
  await settle();
  toggle(true);
  expect(values()).toEqual(["", ""]);
});

it("discards a kept draft only after a second click", async () => {
  const { view, values, toggle } = reopenable();
  await settle();
  const discard = () => view.queryByRole("button", { name: "Discard draft" });
  expect(discard()).toBeNull();
  fireEvent.input(view.getByLabelText("Worker 1 brief"), {
    target: { value: "Mine" },
  });
  flush();
  toggle(false);
  toggle(true);
  await settle();
  expect(values()).toEqual(["Mine", ""]);
  fireEvent.click(discard()!);
  flush();
  expect(values()).toEqual(["Mine", ""]);
  fireEvent.click(view.getByRole("button", { name: "Confirm discard" }));
  flush();
  expect(values()).toEqual(["", ""]);
  toggle(false);
  toggle(true);
  expect(values()).toEqual(["", ""]);
});

it("says once that the view permission is missing", async () => {
  const { view, send, toggle } = reopenable();
  await settle();
  toggle(false);
  send.mockClear();
  send.mockRejectedValue({
    code: "forbidden",
    message: "View permission is missing",
  });
  toggle(true);
  expect((await view.findByRole("alert")).textContent).toContain(
    "View permission is missing",
  );
  await settle();
  expect(kinds(send)).toEqual(["list"]);
});

it("names the coordinator tab and returns a worker only when the host offers it", async () => {
  const taken = {
    ...stoppable,
    status: "manual",
    canStop: false,
    canTakeover: false,
    revision: 4,
  };
  const { view, send } = setup({
    initial: {
      runs: [
        { ...taken, canReturn: true },
        { ...taken, runId: "other", tabName: "other" },
      ],
      coordinator: 1,
      coordinatorName: "lead",
    },
  });
  await view.findByText("Coordinator · lead");
  const buttons = view.getAllByRole("button", { name: /Return to coordinator/ });
  expect(buttons).toHaveLength(1);
  send.mockResolvedValueOnce({
    runs: [{ ...taken, status: "running", canTakeover: true, revision: 5 }],
  });
  fireEvent.click(buttons[0]);
  await view.findByRole("button", { name: "Take over" });
  expect(send).toHaveBeenLastCalledWith({
    spaceId: "A",
    activationEpoch: 1,
    bootId: boot,
    kind: "returnRun",
    runId: stoppable.runId,
    revision: 4,
  });
  expect(view.queryByRole("button", { name: /Return to coordinator/ })).toBeNull();
});
