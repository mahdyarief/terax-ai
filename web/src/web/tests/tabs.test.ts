import { afterEach, describe, expect, it, vi } from "vitest";
import { createRoot, flush } from "solid-js";
import { createTabsSnapshot, parseSnapshot, type RemoteTab } from "../tabs";

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readyState = 1;
  url: string;
  listeners = new Map<string, Array<(e: unknown) => void>>();
  closed = false;
  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }
  addEventListener(name: string, cb: (e: unknown) => void) {
    const list = this.listeners.get(name) ?? [];
    list.push(cb);
    this.listeners.set(name, list);
  }
  emit(name: string, data: unknown) {
    for (const cb of this.listeners.get(name) ?? []) cb({ data });
  }
  close() {
    this.closed = true;
    this.readyState = 2;
  }
}

function tab(id: number, title: string): RemoteTab {
  return {
    window: "main",
    id,
    title,
    kind: "terminal",
    panes: [{ leafId: id, ptyId: id, active: true }],
  } as RemoteTab;
}

afterEach(() => {
  FakeEventSource.instances = [];
  vi.unstubAllGlobals();
});

describe("parseSnapshot", () => {
  it("rejects unsafe version", () => {
    expect(parseSnapshot(JSON.stringify({ version: 1.5, tabs: [] }))).toBeNull();
    expect(parseSnapshot(JSON.stringify({ version: 3, tabs: [] }))?.version).toBe(3);
  });
});

describe("createTabsSnapshot (scoped feeds, document nonce)", () => {
  it("connects with ?document= nonce and updates from its own feed only", () => {
    vi.stubGlobal("EventSource", FakeEventSource as unknown);
    const view = createRoot((dispose) => {
      const tabs = createTabsSnapshot();
      return { tabs, dispose };
    });
    const source = FakeEventSource.instances[0]!;
    expect(source.url).toMatch(/^\/api\/tabs\?document=[0-9a-f]{32}$/);
    source.emit("tabs", JSON.stringify({ version: 1, tabs: [tab(1, "one")] }));
    flush();
    expect(view.tabs.snapshot()?.version).toBe(1);
    expect(view.tabs.snapshot()?.tabs[0]?.title).toBe("one");
    expect(view.tabs.status()).toBe("live");
    source.emit("tabs", JSON.stringify({ version: 2, tabs: [tab(1, "one"), tab(2, "two")] }));
    flush();
    expect(view.tabs.snapshot()?.tabs).toHaveLength(2);
    expect(view.tabs.nonce()).toMatch(/^[0-9a-f]{32}$/);
    view.dispose();
  });

  it("refresh discards stale events from the old feed", () => {
    vi.stubGlobal("EventSource", FakeEventSource as unknown);
    const view = createRoot((dispose) => {
      const tabs = createTabsSnapshot();
      return { tabs, dispose };
    });
    const first = FakeEventSource.instances[0]!;
    view.tabs.refresh();
    const second = FakeEventSource.instances[1]!;
    first.emit("tabs", JSON.stringify({ version: 99, tabs: [tab(9, "stale")] }));
    second.emit("tabs", JSON.stringify({ version: 2, tabs: [tab(1, "fresh")] }));
    flush();
    expect(view.tabs.snapshot()?.tabs[0]?.title).toBe("fresh");
    view.dispose();
  });

  it("authenticated denied stream is stable: probes once, no reconnect loop", async () => {
    vi.stubGlobal("EventSource", FakeEventSource as unknown);
    (FakeEventSource as unknown as { CLOSED: number }).CLOSED = 2;
    const me = vi.fn(async () => ({ status: 200 }));
    vi.stubGlobal("fetch", me);
    const view = createRoot((dispose) => ({ tabs: createTabsSnapshot(), dispose }));
    const source = FakeEventSource.instances[0]!;
    source.readyState = 2;
    source.emit("error", "");
    source.emit("error", "");
    await vi.waitFor(() => expect(view.tabs.status()).toBe("denied"));
    expect(me).toHaveBeenCalledTimes(1);
    expect(me).toHaveBeenCalledWith("/api/me", { credentials: "same-origin" });
    // No second EventSource was opened for the denied stream: the
    // monitor stays in its denied state instead of reloading looping.
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(view.tabs.snapshot()).toBeNull();
    view.dispose();
  });

  it("401 on the session probe surfaces revoked for the pairing return", async () => {
    vi.stubGlobal("EventSource", FakeEventSource as unknown);
    (FakeEventSource as unknown as { CLOSED: number }).CLOSED = 2;
    vi.stubGlobal("fetch", vi.fn(async () => ({ status: 401 })));
    const view = createRoot((dispose) => ({ tabs: createTabsSnapshot(), dispose }));
    const source = FakeEventSource.instances[0]!;
    source.readyState = 2;
    source.emit("error", "");
    await vi.waitFor(() => expect(view.tabs.status()).toBe("revoked"));
    expect(FakeEventSource.instances).toHaveLength(1);
    view.dispose();
  });

  it("401/closed stream surfaces revoked", async () => {
    vi.stubGlobal("EventSource", FakeEventSource as unknown);
    (FakeEventSource as unknown as { CLOSED: number }).CLOSED = 2;
    vi.stubGlobal("fetch", vi.fn(async () => ({ status: 401 })));
    const view = createRoot((dispose) => {
      const tabs = createTabsSnapshot();
      return { tabs, dispose };
    });
    const source = FakeEventSource.instances[0]!;
    source.readyState = 2;
    source.emit("error", "");
    await vi.waitFor(() => expect(view.tabs.status()).toBe("revoked"));
    view.dispose();
  });
});
