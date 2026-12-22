import type { Settings_Serialize } from "@/core/commands";
import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { hostBuiltins, hostDefaults } from "../hostAgents";

type Stored = Settings_Serialize["cliAgents"]["stored"];

const bridge = vi.hoisted(() => ({
  remote: false,
  update: vi.fn(),
  toast: vi.fn(),
  read: (): unknown => undefined,
}));
vi.mock("@/core/commands", () => ({
  commands: { settingsUpdate: bridge.update },
}));
vi.mock("@/core/remoteWorkspace", () => ({
  isRemoteWorkspace: () => bridge.remote,
}));
vi.mock("@/ui/toast", () => ({ toast: { error: bridge.toast } }));
vi.mock("@/core/state", () => ({
  useTopic: () => ({
    get value() {
      return bridge.read();
    },
  }),
}));

const KEY = "terax.dy.agents";
let dispose = () => {};

/** Loads a fresh store against a host that publishes what it accepts. */
async function start(stored: Stored = null, launch = {}) {
  const [value, publish] = createSignal({
    revision: 1,
    agentLaunchCommands: { ...hostDefaults.agentLaunchCommands, ...launch },
    cliAgents: { builtins: hostBuiltins, stored },
  });
  bridge.read = value;
  bridge.update.mockImplementation(async ({ cliAgents }) => {
    const revision = value().revision + 1;
    publish({
      ...value(),
      revision,
      cliAgents: { builtins: hostBuiltins, stored: cliAgents.stored },
    });
    flush();
    return revision;
  });
  const store = await import("../../lib/agentStore");
  const connect = () => {
    createRoot((d) => {
      dispose = d;
      store.connectAgentSettings();
    });
    flush();
  };
  return { ...store, connect };
}

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
});
afterEach(() => {
  dispose();
  bridge.remote = false;
  vi.resetAllMocks();
});

const settle = () => new Promise((resolve) => setTimeout(resolve));
const browser = {
  overrides: { codex: { command: "codex --mine" } },
  custom: [{ id: "custom-ab12", label: "Mine", command: "mine" }],
  order: ["custom-ab12"],
};

it("moves the browser's agents to a host without any, once", async () => {
  localStorage.setItem(KEY, JSON.stringify(browser));
  const store = await start();
  store.connect();
  await settle();
  expect(bridge.update).toHaveBeenCalledOnce();
  const [patch, durable] = bridge.update.mock.calls[0];
  expect(durable).toBe(true);
  expect(patch.cliAgents.migrate).toBe(true);
  expect(patch.cliAgents.stored.overrides).toEqual(browser.overrides);
  expect(patch.cliAgents.stored.custom[0]).toMatchObject({
    id: "custom-ab12",
    brief: { kind: "manual" },
    modelFlag: null,
  });
  expect(localStorage.getItem(KEY)).toBeNull();
  expect(store.agentSettings().custom[0].command).toBe("mine");
});

it("keeps using the browser's copy when the move fails", async () => {
  localStorage.setItem(KEY, JSON.stringify(browser));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const store = await start();
  bridge.update.mockRejectedValue({ store: "disk full" });
  store.connect();
  await settle();
  expect(warn).toHaveBeenCalled();
  expect(bridge.update).toHaveBeenCalledOnce();
  expect(localStorage.getItem(KEY)).not.toBeNull();
  expect(store.agentSettings().overrides.codex?.command).toBe("codex --mine");
  expect(store.agentSettings().builtins).toEqual(hostBuiltins);
});

it("never sends the browser's agents over the host's own", async () => {
  localStorage.setItem(KEY, JSON.stringify(browser));
  const store = await start({
    overrides: { codex: { command: "codex --host" } },
    custom: [],
    order: [],
  });
  store.connect();
  await settle();
  expect(bridge.update).not.toHaveBeenCalled();
  expect(store.agentSettings().overrides.codex?.command).toBe("codex --host");
});

it("carries over the older launch commands, and sends nothing for defaults", async () => {
  const untouched = await start();
  untouched.connect();
  await settle();
  expect(bridge.update).not.toHaveBeenCalled();
  dispose();
  vi.resetModules();

  const store = await start(null, { claude: "my-claude", gemini: "my-gemini" });
  store.connect();
  await settle();
  expect(bridge.update.mock.calls[0][0].cliAgents.stored).toEqual({
    overrides: { claude: { command: "my-claude" } },
    custom: [],
    order: [],
  });
});

it("only reads in /app/", async () => {
  bridge.remote = true;
  localStorage.setItem(KEY, JSON.stringify(browser));
  const store = await start();
  store.connect();
  const before = store.agentSettings();
  expect(before.overrides).toEqual({});
  store.saveAgentSettings({ ...before, order: ["grok"] });
  await settle();
  expect(bridge.update).not.toHaveBeenCalled();
  expect(store.agentSettings()).toEqual(before);
});

it("sends quick edits in order and goes back to the host's list on failure", async () => {
  const store = await start();
  store.connect();
  const base = store.agentSettings();
  store.saveAgentSettings({ ...base, order: ["grok"] });
  store.saveAgentSettings({ ...base, order: ["pi"] });
  await settle();
  expect(
    bridge.update.mock.calls.map(([p]) => p.cliAgents.stored.order),
  ).toEqual([["grok"], ["pi"]]);
  expect(store.agentSettings().order).toEqual(["pi"]);

  bridge.update.mockRejectedValue({ cliAgents: "refused" });
  store.saveAgentSettings({ ...base, order: ["claude"] });
  await settle();
  flush();
  expect(bridge.toast).toHaveBeenCalledWith(
    "Could not save the CLI agents: refused",
  );
  expect(store.agentSettings().order).toEqual(["pi"]);
});
