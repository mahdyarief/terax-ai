import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { createSignal, flush, onCleanup } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import WorkersButton from "../WorkersButton";

const topics = vi.hoisted(() => ({
  names: [] as string[],
  value: ((_name: string) => undefined) as (name: string) => unknown,
}));
vi.mock("@/core/state", () => ({
  useTopic: (name: string) => {
    topics.names.push(name);
    onCleanup(() => topics.names.splice(topics.names.indexOf(name), 1));
    return {
      get value() {
        return topics.value(name);
      },
    };
  },
}));

type Topic = { activationEpoch: number; revision: number; waiting: number };
let publish: (next: Record<string, Topic>) => void;
beforeEach(() => {
  const [value, setValue] = createSignal<Record<string, Topic>>({});
  topics.value = (name) => value()[name];
  publish = (next) => {
    setValue(next);
    flush();
  };
});
afterEach(cleanup);
const settle = async () => {
  await new Promise((resolve) => setTimeout(resolve));
  flush();
};
const at = (revision: number, waiting: number, activationEpoch = 1) => ({
  activationEpoch,
  revision,
  waiting,
});

function setup() {
  const [space, change] = createSignal("A");
  const send = vi.fn().mockResolvedValue({ waiting: 0 });
  const toggle = vi.fn();
  const view = render(() => (
    <WorkersButton
      key={`boot:${space()}:1`}
      spaceId={space()}
      activationEpoch={1}
      bootId="boot"
      open={false}
      toggle={toggle}
      send={send}
    />
  ));
  flush();
  const name = (expected: string) =>
    view.getByRole("button", { name: expected });
  return { view, send, toggle, name, change };
}

it("asks for its own count only while something waits, and names it", async () => {
  const { send, toggle, name } = setup();
  publish({ "workers:A": at(1, 0) });
  await settle();
  expect(send).not.toHaveBeenCalled();
  name("Workers");

  send.mockResolvedValue({ waiting: 2 });
  publish({ "workers:A": at(2, 3) });
  await settle();
  expect(send.mock.calls).toEqual([
    [{ spaceId: "A", activationEpoch: 1, bootId: "boot", kind: "waiting" }],
  ]);
  fireEvent.click(name("Workers, 2 waiting decisions"));
  expect(toggle).toHaveBeenCalledOnce();

  send.mockResolvedValue({ waiting: 1 });
  publish({ "workers:A": at(3, 2) });
  await settle();
  name("Workers, 1 waiting decision");

  // Nothing waits any more: the count goes without another request.
  publish({ "workers:A": at(4, 0) });
  await settle();
  name("Workers");
  expect(send).toHaveBeenCalledTimes(2);
});

it("shows nothing for another activation or a device that may decide nothing", async () => {
  const { send, name } = setup();
  publish({ "workers:A": at(1, 1, 9) });
  await settle();
  expect(send).not.toHaveBeenCalled();
  publish({ "workers:A": at(2, 1) });
  await settle();
  expect(send).toHaveBeenCalledOnce();
  name("Workers");
});

it("never shows a count or a late reply of one Space in another", async () => {
  const { view, send, name, change } = setup();
  send.mockResolvedValueOnce({ waiting: 1 });
  publish({ "workers:A": at(1, 1) });
  await settle();
  name("Workers, 1 waiting decision");
  let late!: (result: { waiting: number }) => void;
  send.mockImplementationOnce(() => new Promise((r) => (late = r)));
  publish({ "workers:A": at(2, 3) });
  change("B");
  flush();
  expect(topics.names).toEqual(["workers:B"]);
  name("Workers");
  late({ waiting: 3 });
  await settle();
  name("Workers");
  view.unmount();
  expect(topics.names).toEqual([]);
});
