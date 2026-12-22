import { hostBuiltins, hostDefaults } from "@/features/agents/tests/hostAgents";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { CliAgentsSection } from "../CliAgentsSection";

const bridge = vi.hoisted(() => ({
  remote: false,
  grant: null as null | { input: boolean; tabs: boolean; app: boolean },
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
  hasFullAccess: () =>
    bridge.grant?.input === true &&
    bridge.grant?.tabs === true &&
    bridge.grant?.app === true,
  getRemoteContext: () =>
    bridge.remote
      ? {
          session: { id: "s1", label: "remote-1" },
          grant: bridge.grant ?? { input: false, tabs: false, app: false },
          documentNonce: "x".repeat(32),
        }
      : null,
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
  bridge.grant = null;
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
/** A closed dialog's exit clone stays in the DOM, inert and aria-hidden. */
const dialogField = (placeholder: string) => {
  const field = (
    screen.getAllByPlaceholderText(placeholder) as HTMLInputElement[]
  ).find((input) => !input.closest('[aria-hidden="true"]'));
  if (!field) throw new Error(`No dialog field for ${placeholder}`);
  return field;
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

it("offers no changes in /app/ without full access", () => {
  bridge.remote = true;
  bridge.grant = { input: false, tabs: true, app: true };
  const view = open();
  expect(view.getByRole("note").textContent).toContain(
    "This device needs full access to change agents. Set it on the computer running Terax.",
  );
  const controls = [
    ...view.getAllByRole("button"),
    ...view.getAllByRole("switch"),
  ] as (HTMLButtonElement | HTMLInputElement)[];
  expect(controls.length).toBeGreaterThan(hostBuiltins.length);
  expect(controls.every((control) => control.disabled)).toBe(true);
});

it("lets a full-access /app/ device add, edit, toggle and reset agents", async () => {
  bridge.remote = true;
  bridge.grant = { input: true, tabs: true, app: true };
  const view = open();
  expect(view.queryByRole("note")).toBeNull();

  // Add an agent.
  fireEvent.click(view.getByRole("button", { name: /Add agent/ }));
  flush();
  type(dialogField("e.g. Aider"), "Aider");
  type(dialogField("e.g. aider --model sonnet"), "aider");
  fireEvent.click(
    screen
      .getAllByRole("button", { name: "Add" })
      .find((button) => button.getAttribute("type") === "submit")!,
  );
  await vi.waitFor(() => expect(bridge.update).toHaveBeenCalledTimes(1));
  expect(bridge.update.mock.calls[0][0].cliAgents.stored.custom[0]).toMatchObject(
    { label: "Aider", command: "aider" },
  );
  flush();

  // Edit a built-in's command.
  fireEvent.click(view.getAllByRole("button", { name: "Edit" })[0]);
  flush();
  type(dialogField("e.g. aider --model sonnet"), "claude --deep");
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await vi.waitFor(() => expect(bridge.update).toHaveBeenCalledTimes(2));
  expect(
    bridge.update.mock.calls[1][0].cliAgents.stored.overrides.claude,
  ).toMatchObject({ command: "claude --deep" });
  flush();

  // Toggle it off.
  fireEvent.click(view.getAllByRole("switch")[0]);
  flush();
  await vi.waitFor(() => expect(bridge.update).toHaveBeenCalledTimes(3));
  expect(
    bridge.update.mock.calls[2][0].cliAgents.stored.overrides.claude,
  ).toMatchObject({ command: "claude --deep", enabled: false });
  flush();

  // Reset it back to the built-in command.
  fireEvent.click(view.getByRole("button", { name: "Reset to claude" }));
  await vi.waitFor(() => expect(bridge.update).toHaveBeenCalledTimes(4));
  expect(
    bridge.update.mock.calls[3][0].cliAgents.stored.overrides.claude,
  ).toBeUndefined();
});
