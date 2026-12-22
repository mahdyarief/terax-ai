import { cleanup, fireEvent, render, waitFor } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import WorkerPanel, {
  type WorkerRequest,
  type WorkerResult,
} from "../WorkerPanel";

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
      bootId="boot"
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
  fill();
  fireEvent.click(view.getByText("Review tasks"));
  await view.findByText("Approve 2 workers");
  change("B");
  flush();
  expect(view.queryByText("Approve 2 workers")).toBeNull();
  expect(briefs()[0].value).toBe("");
  expect(send.mock.calls.map(([r]) => r.kind)).toEqual(["reserve", "list"]);
});

it("retries lost approval replies with the same ticket and exact task text", async () => {
  const { view, send, fill } = setup();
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
  expect(send).toHaveBeenCalledTimes(3);
  const first = briefs()[0];
  expect(first.readOnly).toBe(false);
  fireEvent.input(first, { target: { value: "Edited 0" } });
  flush();
  fireEvent.click(view.getByText("Review tasks"));
  await view.findByText("Approve 2 workers");
  const next = send.mock.calls[3][0];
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
      bootId="boot"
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
    name: "Worker 2 provider",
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
    name: "Worker 1 provider",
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
      bootId="boot"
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

it("loads a proposal into the draft only when the user claims it", async () => {
  const member = {
    provider: "codex" as const,
    tabName: "reviewer",
    brief: "Review the diff",
  };
  const { view, send, briefs } = setup({
    activePane: 4,
    initial: {
      runs: [],
      canManage: true,
      mcp: true,
      proposals: [{ id: "p1", member }],
    },
  });
  send.mockResolvedValueOnce({ runs: [], member }).mockResolvedValueOnce({
    runs: [],
    canManage: true,
    mcp: true,
    proposals: [],
  });
  expect(send.mock.calls.map(([r]) => r.kind)).toEqual(["list"]);
  fireEvent.click(
    await view.findByRole("button", { name: "Load proposal p1" }),
  );
  await waitFor(() => expect(briefs()).toHaveLength(1));
  expect(send.mock.calls[1][0]).toMatchObject({
    kind: "claimProposal",
    id: "p1",
    spaceId: "A",
  });
  expect(send.mock.calls[2][0]).toMatchObject({ kind: "list" });
  expect(send.mock.calls.map(([r]) => r.kind)).toEqual([
    "list",
    "claimProposal",
    "list",
  ]);
  expect(briefs().map((b) => b.value)).toEqual(["Review the diff"]);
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
        name: "Load proposal p1",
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
  expect(row.textContent).toContain("claude");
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
  expect(group.textContent).toContain("claude");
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
    bootId: "boot",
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
