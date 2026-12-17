// @vitest-environment jsdom
import { render } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";

const modelMock = vi.hoisted(() => {
  const damage = () => () => undefined;
  const model = {
    cols: 80,
    rows: 24,
    deferPresentation: () => true,
    consumeDamage: () => 0,
    subscribeDamage: damage,
    setReplySink: () => undefined,
    dispose: () => undefined,
  };
  return { model };
});

vi.mock("../terminal/model", () => ({
  loadGhosttyCore: async () => ({}),
  measureTerminalFont: async () => ({
    scale: 1,
    cellWidth: 8,
    cellHeight: 16,
    capHeight: 11,
    baseline: 12,
  }),
  createRemoteModel: () => modelMock.model,
  fallbackTheme: () => ({
    background: [0, 0, 0],
    foreground: [255, 255, 255],
    cursor: [255, 255, 255],
  }),
  gpuThemeFromRemote: (_theme: unknown, fallback: unknown) => fallback,
  WEB_TERMINAL_FONT: "monospace",
}));

vi.mock("../terminal/feed", () => ({
  RemoteTerminalFeed: class {
    theme = null;
    meta() {}
    snapshot() {}
    data() {}
    resize() {}
    exit() {}
  },
}));


vi.mock("@/features/terminal/ghostty/gpu/terminalVisuals", () => ({
  measureTerminalFont: async () => ({
    scale: 1,
    cellWidth: 8,
    cellHeight: 16,
    capHeight: 11,
    baseline: 12,
  }),
}));

vi.mock("@/features/terminal/ghostty/webgl/WebGlCellRenderer", () => ({
  WebGlCellRenderer: class {
    configure() {}
    attach() {}
    resize() {}
    render() {}
    dispose() {}
  },
}));

vi.mock("@/features/terminal/ghostty/GhosttyBlocks", () => ({
  GhosttyBlocks: class {
    handle() {}
  },
}));

vi.mock("@/features/terminal/ghostty/gpu/TerminalFit", () => ({
  fitTerminalViewport: () => null,
}));

vi.mock("@/features/terminal/ghostty/gpu/textContrast", () => ({
  NO_TEXT_CONTRAST: {},
}));

const apiMock = vi.hoisted(() => ({
  sendResize: vi.fn(async () => undefined),
  sendInput: vi.fn(async () => undefined),
  documentQuery: () => "?document=n1",
}));
vi.mock("../api", () => apiMock);

import { RemoteTerminal } from "../terminal/RemoteTerminal";

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  static CLOSED = 2;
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
  emit(name: string, data: unknown = "") {
    for (const cb of this.listeners.get(name) ?? []) cb({ data });
  }
  close() {
    this.closed = true;
    this.readyState = 2;
  }
}

afterEach(() => {
  FakeEventSource.instances = [];
  vi.unstubAllGlobals();
});

function stubDom() {
  vi.stubGlobal("EventSource", FakeEventSource as unknown);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
}

describe("RemoteTerminal stream lifecycle", () => {
  it("switching ptyId closes the old stream and opens the new one", async () => {
    stubDom();
    const [ptyId, setPtyId] = createSignal(1);
    const { unmount } = render(() => <RemoteTerminal ptyId={ptyId()} />);

    await vi.waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const first = FakeEventSource.instances[0]!;
    expect(first.url).toContain("/api/pty/1/stream");
    setPtyId(2);
    await vi.waitFor(() => expect(FakeEventSource.instances).toHaveLength(2));
    expect(first.closed).toBe(true);
    expect(FakeEventSource.instances[1]!.url).toContain("/api/pty/2/stream");
    unmount();
  });

  it("dispose cancels the pending reconnect (no delayed stream)", async () => {
    stubDom();
    const [ptyId] = createSignal(1);
    const { unmount } = render(() => <RemoteTerminal ptyId={ptyId()} />);
    await vi.waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const source = FakeEventSource.instances[0]!;
    // A dropped stream (not CLOSED) schedules a reconnect.
    source.emit("error");
    await vi.waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    unmount();
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(FakeEventSource.instances).toHaveLength(1);
  });
});

describe("RemoteTerminal typing bar", () => {
  it("typingBar=false renders no TypingBar even when typing is true", async () => {
    stubDom();
    const { queryByRole, unmount } = render(() => (
      <RemoteTerminal ptyId={1} typing typingBar={false} />
    ));
    await vi.waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    expect(queryByRole("toolbar", { name: "Terminal keys" })).toBeNull();
    unmount();
  });

  it("typingBar overrides typing when true", async () => {
    stubDom();
    const { findByRole, unmount } = render(() => (
      <RemoteTerminal ptyId={1} typing={false} typingBar />
    ));
    expect(await findByRole("toolbar", { name: "Terminal keys" })).toBeTruthy();
    unmount();
  });
});
