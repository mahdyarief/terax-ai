import { beforeEach, describe, expect, it, vi } from "vitest";

// `store` is created at module load, so both mocks must be in place before
// `./store` is imported.
const fake = vi.hoisted(() => ({
  entries: [] as [string, unknown][],
  emitted: [] as { key: string; value: unknown }[],
  changeListeners: [] as ((key: string, value: unknown) => void)[],
}));

vi.mock("@tauri-apps/plugin-store", () => ({
  LazyStore: class {
    entries = async () => fake.entries;
    get = async (key: string) => fake.entries.find(([k]) => k === key)?.[1];
    set = async (key: string, value: unknown) => {
      fake.entries = [...fake.entries.filter(([k]) => k !== key), [key, value]];
    };
    save = async () => undefined;
    onChange = async (cb: (key: string, value: unknown) => void) => {
      fake.changeListeners.push(cb);
      return () => void fake.changeListeners.splice(0);
    };
  },
  Store: class {},
}));

vi.mock("@tauri-apps/api/event", () => ({
  emit: async (_event: string, payload: { key: string; value: unknown }) => {
    fake.emitted.push(payload);
  },
  listen: async () => () => undefined,
}));

async function load() {
  vi.resetModules();
  return import("./store");
}

describe("terminalResumeAgents", () => {
  beforeEach(() => {
    fake.entries = [];
    fake.emitted = [];
    fake.changeListeners = [];
  });

  it("is on when nothing was ever saved", async () => {
    const { loadPreferences } = await load();
    expect((await loadPreferences()).terminalResumeAgents).toBe(true);
  });

  it("is written under its own key and announced", async () => {
    const { setTerminalResumeAgents } = await load();
    await setTerminalResumeAgents(false);
    expect(fake.entries).toEqual([["terminalResumeAgents", false]]);
    expect(fake.emitted).toEqual([
      { key: "terminalResumeAgents", value: false },
    ]);
  });

  it("reads back what was written", async () => {
    await (await load()).setTerminalResumeAgents(false);
    const { loadPreferences } = await load();
    expect((await loadPreferences()).terminalResumeAgents).toBe(false);
  });

  it("reaches another window as the preference it names", async () => {
    const { onPreferencesChange } = await load();
    const seen: [string, unknown][] = [];
    await onPreferencesChange((key, value) => seen.push([key, value]));
    for (const listener of fake.changeListeners) {
      listener("terminalResumeAgents", false);
    }
    expect(seen).toEqual([["terminalResumeAgents", false]]);
  });
});
