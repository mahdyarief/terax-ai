import { hostBuiltins, hostDefaults } from "@/features/agents/tests/hostAgents";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { CliAgentsSection } from "../CliAgentsSection";

const bridge = vi.hoisted(() => ({
  remote: false,
  update: vi.fn(),
  read: (): unknown => undefined,
}));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: vi.fn(async () => true),
}));
vi.mock("@/core/commands", () => ({
  commands: {
    settingsUpdate: bridge.update,
    wslListDistros: async () => [],
    remoteSshHosts: async () => [],
  },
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

// Loaded on first use; a cold import can outlast the query's wait.
beforeAll(async () => {
  await import("@/ui/dialog-surface");
});

// The store outlives a test, so revisions keep rising across them.
let revision = 0;
beforeEach(() => {
  const [value, publish] = createSignal({
    ...hostDefaults,
    revision: ++revision,
  });
  bridge.read = value;
  bridge.update.mockImplementation(async ({ cliAgents }) => {
    publish({
      ...value(),
      revision: ++revision,
      cliAgents: { builtins: hostBuiltins, stored: cliAgents.stored },
    });
    return revision;
  });
});
afterEach(() => {
  cleanup();
  bridge.remote = false;
  vi.clearAllMocks();
});

function open() {
  const view = render(() => <CliAgentsSection />);
  flush();
  return view;
}
const type = (input: HTMLElement, value: string) => {
  fireEvent.input(input, { target: { value } });
  flush();
};

it("lists Freebuff and saves how an agent gets its task and model", async () => {
  const view = open();
  expect(view.getByText("Freebuff")).toBeDefined();
  // Antigravity takes its task after an option, so both fields are shown.
  fireEvent.click(view.getAllByRole("button", { name: "Edit" })[2]);
  flush();
  const task = (await screen.findByRole("textbox", {
    name: "Task option",
  })) as HTMLInputElement;
  expect(screen.getByText(/do not put passwords or keys in them/)).toBeDefined();
  const model = screen.getByRole("textbox", {
    name: "Model option",
  }) as HTMLInputElement;
  expect([task.value, model.value]).toEqual([
    "--prompt-interactive",
    "--model",
  ]);
  const save = screen.getByRole("button", {
    name: "Save",
  }) as HTMLButtonElement;
  type(task, "--prompt; ls");
  expect(save.disabled).toBe(true);
  type(task, "--task");
  type(model, "");
  expect(save.disabled).toBe(false);
  fireEvent.click(save);
  await vi.waitFor(() => expect(bridge.update).toHaveBeenCalledOnce());
  expect(bridge.update.mock.calls[0][0].cliAgents.stored.overrides).toEqual({
    antigravity: { brief: { kind: "flag", flag: "--task" }, modelFlag: null },
  });
});

it("offers no changes in /app/", () => {
  bridge.remote = true;
  const view = open();
  expect(view.getByRole("note").textContent).toContain(
    "only be changed on the computer running Terax",
  );
  const controls = [
    ...view.getAllByRole("button"),
    ...view.getAllByRole("switch"),
  ] as (HTMLButtonElement | HTMLInputElement)[];
  expect(controls.length).toBeGreaterThan(hostBuiltins.length);
  expect(controls.every((control) => control.disabled)).toBe(true);
});
