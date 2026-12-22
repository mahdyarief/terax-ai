// @vitest-environment jsdom
import { render } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";

const modelMock = vi.hoisted(() => {
  const damage = () => () => undefined;
  const model = {
    setColors() {},
    cols: 80,
    rows: 24,
    deferPresentation: vi.fn(() => true),
    scrollPosition: () => ({ offset: 0, history: 0 }),
    trackedSelection: () => null,
    cursor: () => ({ x: 0, y: 0 }),
    consumeDamage: () => 0,
    subscribeDamage: damage,
    setReplySink: () => undefined,
    dispose: vi.fn(),
  };
  return { model };
});

vi.mock("../terminal/model", () => ({
  loadGhosttyCore: async () => ({}),
  rgbToInt: () => 0,
  measureTerminalFont: async () => ({
    deviceCellWidth: 8,
    deviceCellHeight: 16,
    scale: 1,
    cellWidth: 8,
    cellHeight: 16,
    capHeight: 11,
    baseline: 12,
  }),
  createRemoteModel: () => modelMock.model,
  fallbackTheme: () => ({
    palette: [],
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
    waiting = false;
    get cols() {
      return modelMock.model.cols;
    }
    get rows() {
      return modelMock.model.rows;
    }
    want() {}
    unwant() {}
    meta() {}
    snapshot() {}
    data() {}
    resize() {}
    exit() {}
  },
}));


vi.mock("@/features/terminal/ghostty/gpu/terminalVisuals", () => ({
  rgbToInt: () => 0,
  measureTerminalFont: async () => ({
    deviceCellWidth: 8,
    deviceCellHeight: 16,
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
  fitTerminalViewport: () => ({ cols: 100, rows: 40 }),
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
const setColors = vi.hoisted(() => vi.fn(async () => null));
vi.mock("@/core/commands", async (original) => {
  const real = await original<typeof import("@/core/commands")>();
  return { ...real, commands: { ...real.commands, ptySetColors: setColors } };
});

import { RemoteTerminal, RemoteTerminalView } from "../terminal/RemoteTerminal";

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
  modelMock.model.deferPresentation.mockReturnValue(true);
  Object.assign(modelMock.model, { cols: 80, rows: 24 });
  FakeEventSource.instances = [];
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const observers: Array<() => void> = [];
function stubDom() {
  observers.length = 0;
  vi.stubGlobal("EventSource", FakeEventSource as unknown);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(run: () => void) {
        observers.push(run);
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
}

describe("RemoteTerminal stream lifecycle", () => {
  it("takes focus on activation without stealing it from another input", async () => {
    stubDom();
    const [focused, setFocused] = createSignal(false);
    const view = render(() => (
      <>
        <input aria-label="Other field" />
        <RemoteTerminal ptyId={9} app focused={focused()} />
      </>
    ));
    const terminal = await view.findByLabelText("Terminal input");
    setFocused(true);
    await vi.waitFor(() => expect(document.activeElement).toBe(terminal));
    setFocused(false);
    const field = view.getByLabelText("Other field");
    field.focus();
    await Promise.resolve();
    setFocused(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(document.activeElement).toBe(field);
    view.unmount();
  });

  it("tells the host the theme it draws with, only from the app page", async () => {
    stubDom();
    setColors.mockClear();
    const monitor = render(() => <RemoteTerminal ptyId={8} />);
    await vi.waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    FakeEventSource.instances[0]!.emit("open");
    expect(setColors).not.toHaveBeenCalled();
    monitor.unmount();
    const app = render(() => <RemoteTerminal ptyId={9} app />);
    await vi.waitFor(() => expect(FakeEventSource.instances).toHaveLength(2));
    FakeEventSource.instances[1]!.emit("open");
    expect(setColors).toHaveBeenCalledExactlyOnceWith(
      9,
      expect.objectContaining({ background: expect.any(Array) }),
    );
    app.unmount();
  });

  it("cancels pending resize when a tab disappears before the debounce", async () => {
    stubDom();
    apiMock.sendResize.mockClear();
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(640);
    const { unmount } = render(() => <RemoteTerminal ptyId={9} canResize />);
    await vi.waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    unmount();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(apiMock.sendResize).not.toHaveBeenCalled();
  });

  it("streams only visible leaves and never borrows a sibling PTY", async () => {
    stubDom();
    const [visible, show] = createSignal(false);
    const scopedTabs = {
      snapshot: () => ({
        version: 1,
        tabs: [{
          kind: "terminal", spaceId: "a", id: 5, title: "test", window: "main",
          panes: [
            { leafId: 11, ptyId: 101, active: true },
            { leafId: 12, ptyId: 102, active: false },
          ],
        }],
      }),
    };
    const pane = (leafId: number) => (
      <RemoteTerminalView
        tabId={5}
        leafId={leafId}
        visible={visible()}
        focused={false}
        spaceId={() => "a"}
        scopedTabs={scopedTabs}
        context={null}
        grant={{ input: false, tabs: false, app: true }}
      />
    );
    const { unmount } = render(() => <>{pane(12)}{pane(13)}</>);
    expect(FakeEventSource.instances).toHaveLength(0);
    show(true);
    await vi.waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const stream = FakeEventSource.instances[0]!;
    expect(stream.url).toContain("/api/pty/102/stream");
    show(false);
    await vi.waitFor(() => expect(stream.closed).toBe(true));
    unmount();
  });

  /** One `/app` pane per leaf; tab, leaf and PTY share a number (PTY + 100). */
  function panes(leaves: number[]) {
    const [shown, show] = createSignal(leaves[0]!);
    const [open, setOpen] = createSignal(leaves.map((id) => ({ id, pty: id + 100 })));
    const scopedTabs = {
      snapshot: () => ({
        version: 1,
        tabs: open().map(({ id, pty }) => ({
          kind: "terminal" as const, spaceId: "a", id, title: "test", window: "main",
          panes: [{ leafId: id, ptyId: pty, active: true }],
        })),
      }),
    };
    const view = render(() => (
      <>
        {leaves.map((id) => (
          <RemoteTerminalView
            tabId={id}
            leafId={id}
            visible={shown() === id}
            focused={shown() === id}
            spaceId={() => "a"}
            scopedTabs={scopedTabs}
            context={null}
            grant={{ input: true, tabs: false, app: true }}
          />
        ))}
      </>
    ));
    const terminal = (id: number) =>
      view.container.querySelector(`[data-terminal-drop-leaf="${id}"]`);
    const streams = (id: number) =>
      FakeEventSource.instances.filter((s) => s.url.includes(`/pty/${id + 100}/`));
    /** Shows `id` and waits until its stream is live. */
    const visit = async (id: number) => {
      const before = streams(id).length;
      show(id);
      await vi.waitFor(() => expect(streams(id).length).toBe(before + 1));
      streams(id).at(-1)!.emit("open");
    };
    return { view, terminal, streams, visit, setOpen, show };
  }
  const openStreams = () => FakeEventSource.instances.filter((s) => !s.closed);

  it("keeps a hidden terminal and returns to it without a label", async () => {
    stubDom();
    apiMock.sendResize.mockClear();
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(640);
    modelMock.model.dispose.mockClear();
    const { view, terminal, streams, visit, show } = panes([21, 22]);
    await vi.waitFor(() => expect(streams(21)).toHaveLength(1));
    streams(21)[0]!.emit("open");
    const first = terminal(21);
    await visit(22);
    expect(streams(21)[0]!.closed).toBe(true);
    expect(openStreams()).toHaveLength(1);
    expect(terminal(21)).toBe(first);

    streams(22)[0]!.emit("meta", "{}");
    // Waking the window must not resize the hidden shell.
    await new Promise((resolve) => setTimeout(resolve, 600));
    apiMock.sendResize.mockClear();
    window.dispatchEvent(new Event("focus"));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((apiMock.sendResize.mock.calls as unknown[][]).map(([id]) => id)).toEqual([122]);

    show(21);
    await vi.waitFor(() => expect(streams(21)).toHaveLength(2));
    // Before the stream answers.
    expect(terminal(21)!.textContent).not.toContain("Opening terminal…");
    expect(terminal(21)).toBe(first);
    expect(openStreams()).toHaveLength(1);
    expect(modelMock.model.dispose).not.toHaveBeenCalled();
    view.unmount();
    expect(openStreams()).toHaveLength(0);
  });

  it("names a slow opening only after half a second", async () => {
    stubDom();
    const { view, terminal, streams, show } = panes([21, 22]);
    const label = (id: number) =>
      terminal(id)!.querySelector('[role="status"]')!.textContent;
    await vi.waitFor(() => expect(streams(21)).toHaveLength(1));
    expect(label(21)).toBe("");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(label(21)).toBe("");
    await vi.waitFor(() => expect(label(21)).toBe("Opening terminal…"));
    streams(21)[0]!.emit("open");
    await vi.waitFor(() => expect(label(21)).toBe(""));
    // Trouble is told at once.
    streams(21)[0]!.emit("error");
    await vi.waitFor(() => expect(label(21)).toBe("Reconnecting…"));
    show(22);
    await vi.waitFor(() => expect(streams(22)).toHaveLength(1));
    streams(22)[0]!.emit("open");
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(label(22)).toBe("");
    view.unmount();
  });

  it("a stream refused before hiding is opened anew on return", async () => {
    stubDom();
    const { view, terminal, streams, visit, show } = panes([21, 22]);
    await vi.waitFor(() => expect(streams(21)).toHaveLength(1));
    streams(21)[0]!.readyState = 2;
    streams(21)[0]!.emit("error");
    await vi.waitFor(() => expect(terminal(21)!.textContent).toContain("refused"));
    await visit(22);
    show(21);
    await vi.waitFor(() => expect(streams(21)).toHaveLength(2));
    view.unmount();
  });

  it("keeps the six terminals shown last and drops older ones", async () => {
    stubDom();
    const ids = [31, 32, 33, 34, 35, 36, 37, 38];
    const { view, terminal, streams, visit } = panes(ids);
    await vi.waitFor(() => expect(streams(31)).toHaveLength(1));
    for (const id of ids.slice(1, 7)) await visit(id);
    expect(terminal(31)).not.toBeNull();
    // Shown again, so 32 is now the oldest.
    await visit(31);
    await visit(38);
    await vi.waitFor(() => expect(terminal(32)).toBeNull());
    expect(ids.filter((id) => terminal(id))).toEqual([31, 33, 34, 35, 36, 37, 38]);
    expect(openStreams()).toHaveLength(1);
    await visit(32);
    expect(terminal(32)).not.toBeNull();
    view.unmount();
  });

  it("disposes a hidden terminal when its tab closes or its PTY changes", async () => {
    stubDom();
    const { view, terminal, streams, visit, setOpen } = panes([41, 42, 43]);
    await vi.waitFor(() => expect(streams(41)).toHaveLength(1));
    await visit(42);
    await visit(43);
    modelMock.model.dispose.mockClear();
    setOpen((tabs) => tabs.filter((tab) => tab.id !== 41));
    await vi.waitFor(() => expect(terminal(41)).toBeNull());
    expect(modelMock.model.dispose).toHaveBeenCalledTimes(1);
    setOpen((tabs) => tabs.map((tab) => (tab.id === 42 ? { ...tab, pty: 999 } : tab)));
    await vi.waitFor(() => expect(terminal(42)).toBeNull());
    expect(modelMock.model.dispose).toHaveBeenCalledTimes(2);
    expect(openStreams()).toHaveLength(1);
    view.unmount();
  });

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

  it("a dropped stream is closed before the next one opens", async () => {
    stubDom();
    const [ptyId] = createSignal(1);
    render(() => <RemoteTerminal ptyId={ptyId()} />);
    await vi.waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const dropped = FakeEventSource.instances[0]!;
    dropped.readyState = 0;
    dropped.emit("error");
    await vi.waitFor(() => expect(FakeEventSource.instances).toHaveLength(2), { timeout: 3000 });
    expect(FakeEventSource.instances.map((s) => s.closed)).toEqual([true, false]);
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

describe("terminals drawn ahead of their first visit", () => {
  type Tab = { id: number; pty: number | null; rank?: number; now?: boolean };
  const onPending = vi.fn();
  let visibility: DocumentVisibilityState = "visible";

  /** Views of one Space; `rank` as App.tsx gives it, PTY as the host does. */
  function space(initial: Tab[], limit?: number) {
    stubDom();
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
    vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
    visibility = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(640);
    modelMock.model.deferPresentation.mockReturnValue(false);
    Object.assign(modelMock.model, { cols: 100, rows: 40 });
    apiMock.sendResize.mockClear();
    apiMock.sendInput.mockClear();
    onPending.mockClear();
    const [shown, show] = createSignal(initial[0]!.id);
    const [tabs, setTabs] = createSignal(initial);
    const scopedTabs = {
      snapshot: () => ({
        version: 1,
        tabs: tabs().map(({ id, pty }) => ({
          kind: "terminal" as const, spaceId: "a", id, title: "test", window: "main",
          panes: [{ leafId: id, ptyId: pty, active: true }],
        })),
      }),
    };
    const view = render(() => (
      <>
        {initial.map(({ id }) => (
          <RemoteTerminalView
            tabId={id}
            leafId={id}
            visible={shown() === id}
            focused={shown() === id}
            spaceId={() => "a"}
            scopedTabs={scopedTabs}
            context={null}
            grant={{ input: true, tabs: false, app: true }}
            warmRank={tabs().find((tab) => tab.id === id)?.rank}
            warmLimit={limit}
            warmNow={tabs().find((tab) => tab.id === id)?.now}
            onPending={onPending}
          />
        ))}
      </>
    ));
    const all = () =>
      FakeEventSource.instances.map((s) => Number(/pty\/(\d+)/.exec(s.url)![1]));
    const open = () => FakeEventSource.instances.filter((s) => !s.closed);
    /** Waits for the stream of `pty` and lets the host answer it. */
    const answer = async (pty: number) => {
      const stream = await vi.waitFor(() => {
        const last = FakeEventSource.instances.at(-1);
        expect(last?.url).toContain(`/pty/${pty}/`);
        return last!;
      });
      for (const name of ["open", "meta", "snapshot"]) stream.emit(name, "{}");
      return stream;
    };
    return { view, show, setTabs, all, open, answer };
  }
  const tab = (id: number, rank?: number): Tab => ({ id, pty: id + 100, rank });
  const pause = (ms = 400) => new Promise((resolve) => setTimeout(resolve, ms));
  const setVisibility = (value: DocumentVisibilityState) => {
    visibility = value;
    document.dispatchEvent(new Event("visibilitychange"));
  };

  it("starts after the shown one, by rank, with one stream at a time", async () => {
    const { view, all, open, answer } = space([tab(1, 0), tab(2, 3), tab(3, 1), tab(4, 2)]);
    await vi.waitFor(() => expect(all()).toEqual([101]));
    await pause();
    // The shown terminal has no content yet.
    expect(all()).toEqual([101]);
    await answer(101);
    for (const pty of [103, 104, 102]) {
      const stream = await answer(pty);
      expect(open()).toHaveLength(2);
      await vi.waitFor(() => expect(stream.closed).toBe(true));
    }
    await pause();
    expect(all()).toEqual([101, 103, 104, 102]);
    expect(open()).toHaveLength(1);
    // The panes stay drawn, and none of them claimed its shell.
    expect(view.container.querySelectorAll("[data-terminal-drop-leaf]")).toHaveLength(4);
    expect((apiMock.sendResize.mock.calls as unknown[][]).every(([, , , , hidden]) => hidden)).toBe(true);
    expect(apiMock.sendInput).not.toHaveBeenCalled();
    view.unmount();
  });

  it("asks for a hidden shell's size once before its stream, and again after the pane changed", async () => {
    const { view, all, answer } = space([tab(1, 0), tab(2, 1)]);
    const resizes = () => apiMock.sendResize.mock.calls as unknown[][];
    await answer(101);
    await answer(102);
    // The shown shell has its size already; the hidden one is told so.
    expect(resizes()).toEqual([[102, { cols: 100, rows: 40 }, "", undefined, true]]);
    await pause(700);
    expect(all()).toEqual([101, 102]);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(700);
    observers.forEach((run) => run());
    await vi.waitFor(() => expect(all()).toEqual([101, 102, 102]));
    expect(resizes().filter(([id]) => id === 102)).toHaveLength(2);
    expect(view.container.querySelectorAll("[data-terminal-drop-leaf]")).toHaveLength(2);
    view.unmount();
  });

  it("opens a visited pane although its hidden size request has no answer", async () => {
    const { view, show, all, open, answer } = space([tab(1, 0), tab(2, 1)]);
    let settle = () => {};
    apiMock.sendResize.mockImplementationOnce(
      () => new Promise<undefined>((resolve) => { settle = () => resolve(undefined); }),
    );
    await answer(101);
    await vi.waitFor(() => expect(apiMock.sendResize).toHaveBeenCalledTimes(1));
    expect(all()).toEqual([101]);
    show(2);
    await vi.waitFor(() => expect(all()).toEqual([101, 102]));
    settle();
    await pause();
    expect(all()).toEqual([101, 102]);
    expect(open()).toHaveLength(1);
    view.unmount();
  });

  it("takes no focus and opens no pending terminal", async () => {
    const { view, all, answer } = space([tab(1, 0), { id: 2, pty: null, rank: 1 }, tab(3, 2), tab(4)]);
    await answer(101);
    const focused = document.activeElement;
    const stream = await answer(103);
    await vi.waitFor(() => expect(stream.closed).toBe(true));
    await pause();
    expect(document.activeElement).toBe(focused);
    expect(onPending).not.toHaveBeenCalled();
    // Without a rank (another Space) a terminal waits for its visit.
    expect(all()).toEqual([101, 103]);
    view.unmount();
  });

  it("stops at once on a switch and goes on with the visited pane's own stream", async () => {
    const { view, show, all, open, answer } = space([tab(1, 0), tab(2, 1), tab(3, 2)]);
    await answer(101);
    await vi.waitFor(() => expect(all()).toEqual([101, 102]));
    show(3);
    await vi.waitFor(() => expect(all()).toEqual([101, 102, 103]));
    expect(open().map((s) => s.url)).toEqual([expect.stringContaining("/pty/103/")]);
    // The unfinished one comes again once the new terminal is drawn.
    await answer(103);
    await vi.waitFor(() => expect(all()).toEqual([101, 102, 103, 102]));
    const warming = FakeEventSource.instances.at(-1)!;
    show(2);
    await vi.waitFor(() => expect(open()).toEqual([warming]));
    await pause();
    expect(open()).toEqual([warming]);
    expect(all()).toHaveLength(4);
    view.unmount();
  });

  it("opens a chosen pane at once, over the limit and before the one being drawn", async () => {
    const { view, show, setTabs, answer, all, open } = space([tab(1), tab(2, 0), tab(3, 1)], 1);
    await answer(101);
    await vi.waitFor(() => expect(all()).toEqual([101, 102]));
    setTabs([tab(1), tab(2, 0), { ...tab(3, 1), now: true }]);
    const chosen = await answer(103);
    await vi.waitFor(() => expect(open()).toHaveLength(1));
    // Drawn: the switch then needs no other answer before it shows.
    show(3);
    await vi.waitFor(() => expect(all().filter((pty) => pty === 103)).toHaveLength(2));
    expect(chosen.closed).toBe(true);
    expect(apiMock.sendInput).not.toHaveBeenCalled();
    view.unmount();
  });

  it("does nothing in the background", async () => {
    const { view, all, open, answer } = space([tab(1, 0), tab(2, 1)]);
    await answer(101);
    await vi.waitFor(() => expect(all()).toEqual([101, 102]));
    setVisibility("hidden");
    await vi.waitFor(() => expect(open()).toHaveLength(0));
    await pause();
    expect(all()).toEqual([101, 102]);
    setVisibility("visible");
    await answer(101);
    await answer(102);
    view.unmount();
  });

  it("keeps to the limit and never drops a visited pane for one drawn ahead", async () => {
    const ids = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    const { view, show, all, answer } = space(ids.map((id) => tab(id, id)));
    const drawn = () =>
      [...view.container.querySelectorAll<HTMLElement>("[data-terminal-drop-leaf]")].map((el) => Number(el.dataset.terminalDropLeaf));
    await answer(101);
    for (const id of [2, 3, 4, 5, 6, 7]) await answer(id + 100);
    await pause();
    expect(all()).toHaveLength(7);
    // 1 was visited: the one drawn ahead last makes room.
    show(9);
    await answer(109);
    await vi.waitFor(() => expect(drawn()).toEqual([1, 2, 3, 4, 5, 6, 9]));
    await pause();
    expect(all()).toHaveLength(8);
    view.unmount();
  });

  it("draws fewer ahead with a lower limit, and again only for a new PTY", async () => {
    const tabs = [tab(1, 0), tab(2, 1), tab(3, 2), tab(4, 3)];
    const { view, setTabs, all, answer } = space(tabs, 2);
    await answer(101);
    await answer(102);
    await answer(103);
    await pause();
    expect(all()).toEqual([101, 102, 103]);
    setTabs(tabs.map((entry) => (entry.id === 2 ? { ...entry, pty: 202 } : { ...entry })));
    await answer(202);
    await pause();
    expect(all()).toEqual([101, 102, 103, 202]);
    view.unmount();
  });

  it("gives up on a host that refuses or does not answer", async () => {
    const { view, all, open, answer } = space([tab(1, 0), tab(2, 1), tab(3, 2)]);
    await answer(101);
    await vi.waitFor(() => expect(all()).toEqual([101, 102]));
    FakeEventSource.instances.at(-1)!.emit("error");
    await vi.waitFor(() => expect(all()).toEqual([101, 102, 103]));
    await vi.waitFor(() => expect(open()).toHaveLength(1), 6000);
    await pause(1200);
    expect(all()).toEqual([101, 102, 103]);
    view.unmount();
  }, 10_000);
});
