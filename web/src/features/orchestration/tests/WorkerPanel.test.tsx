import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import WorkerPanel, {
  type WorkerRequest,
  type WorkerResult,
} from "../WorkerPanel";

afterEach(cleanup);
function setup() {
  const [id, change] = createSignal("A");
  const send = vi
    .fn<(r: WorkerRequest) => Promise<WorkerResult>>()
    .mockResolvedValue({ approvalId: "ticket", runs: [] });
  const view = render(() => (
    <WorkerPanel
      spaceId={id()}
      name={id()}
      activationEpoch={1}
      bootId="boot"
      send={send}
      focus={vi.fn()}
      close={vi.fn()}
    />
  ));
  flush();
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "list", spaceId: "A" }),
  );
  send.mockClear();
  const fill = () =>
    view.getAllByRole("textbox").forEach((input, i) => {
      fireEvent.input(input, { target: { value: `Task\n${i}` } });
      flush();
    });
  return { view, send, fill, change };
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
  const { view, send, fill, change } = setup();
  fill();
  fireEvent.click(view.getByText("Review tasks"));
  await view.findByText("Approve 2 workers");
  change("B");
  flush();
  expect(view.queryByText("Approve 2 workers")).toBeNull();
  expect((view.getAllByRole("textbox")[0] as HTMLTextAreaElement).value).toBe(
    "",
  );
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
  const { view, send, fill } = setup();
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
  expect(
    view.getAllByRole("textbox").map((t) => (t as HTMLTextAreaElement).value),
  ).toEqual(["Task\n0", "Task\n1"]);

  fireEvent.click(view.getByText("Edit draft"));
  flush();
  expect(view.queryByText("Approve 2 workers")).toBeNull();
  expect(send).toHaveBeenCalledTimes(3);
  const first = view.getAllByRole("textbox")[0] as HTMLTextAreaElement;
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
