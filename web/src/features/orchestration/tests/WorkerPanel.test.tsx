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
  fireEvent.click(approve);
  await view.findByText("Review tasks");
  expect(send.mock.calls[1]).toEqual(send.mock.calls[2]);
  expect(send.mock.calls[1][0]).toMatchObject({
    kind: "approve",
    approvalId: "ticket",
    members: [{ brief: "Task\n0" }, { brief: "Task\n1" }],
  });
});
