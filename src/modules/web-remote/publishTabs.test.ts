import { beforeEach, describe, expect, it, vi } from "vitest";

const sent: Array<{ count: number; resolve: () => void; done?: boolean }> = [];

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(
    (_cmd: string, args: { tabs: unknown[] }) =>
      new Promise<void>((resolve) => {
        sent.push({ count: args.tabs.length, resolve });
      }),
  ),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("@/modules/terminal/lib/agentActivity", () => ({
  useAgentActivityStore: {
    getState: () => ({ phases: {}, agents: {} }),
    subscribe: () => () => {},
  },
}));
vi.mock("@/modules/terminal/lib/ptyChanges", () => ({
  subscribePtyChanges: () => () => {},
}));
vi.mock("@/modules/terminal/lib/terminalSessionApi", () => ({
  ptyIdForLeaf: () => null,
}));
vi.mock("@/modules/spaces", () => ({
  useSpaces: { getState: () => ({ spaces: [] }), subscribe: () => () => {} },
}));
vi.mock("./tabPayload", () => ({
  buildRemoteTabs: ({ tabs }: { tabs: unknown[] }) => tabs,
}));

const { publishTabsNow, setRemotePublishingEnabled } = await import(
  "./publishTabs"
);

const flush = () => new Promise((r) => setTimeout(r, 0));
const tabs = (n: number) =>
  Array.from({ length: n }, (_, id) => ({ id })) as never[];

describe("publishTabsNow", () => {
  beforeEach(() => {
    sent.length = 0;
    setRemotePublishingEnabled(true);
  });

  it("never has two lists in flight, and the newest lands last", async () => {
    // Two invokes in flight through the relay can arrive in any order. A page
    // leaving for the monitor publishes an empty list last; if an earlier
    // list landed after it, the monitor listed the page's tabs twice.
    const calls = [publishTabsNow(tabs(3)), publishTabsNow(tabs(2)), publishTabsNow([])];
    for (let i = 0; i < 5; i++) {
      await flush();
      const open = sent.filter((s) => !s.done);
      expect(open.length).toBeLessThanOrEqual(1);
      for (const s of open) {
        s.done = true;
        s.resolve();
      }
    }
    await Promise.all(calls);
    expect(sent[sent.length - 1]?.count).toBe(0);
  });
});
