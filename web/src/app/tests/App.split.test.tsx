import { App } from "@/app/App";
import { useTopic } from "@/core/state";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  isTauri: () => true,
}));
vi.mock("@tauri-apps/api/event", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/event")>()),
  listen: vi.fn(async () => vi.fn()),
}));
vi.mock("@/features/theme/ThemeProvider", () => ({
  useTheme: () => ({ themeId: "terax-default", customThemes: [] }),
}));
vi.mock("@tauri-apps/api/path", () => ({
  homeDir: vi.fn(async () => "/home"),
}));
vi.mock("@/features/settings/appearance/themeEditBridge", () => ({
  installThemeEditing: vi.fn(),
}));
vi.mock("@/app/repositoryViews", async (original) => {
  const actual = await original<typeof import("@/app/repositoryViews")>();
  return {
    ...actual,
    FileExplorer: (p: any) => (
      <button
        type="button"
        data-testid="mock-open-to-side"
        data-root={p.rootPath}
        onClick={() => p.onOpenFileToSide?.("/work/file.txt")}
      >
        Open to the Side
      </button>
    ),
  };
});
vi.mock("@/app/windowLifecycle", () => ({
  createWindowLifecycle: () => ({
    close: { pending: () => null, request: vi.fn(), cancel: vi.fn() },
  }),
}));

const ipc = vi.hoisted(() => ({
  openSettingsWindow: vi.fn(async () => null),
  controlFrontendReady: vi.fn(async () => {}),
  workspaceCommand: vi.fn(async () => null),
  scmGetTarget: vi.fn(async () => null),
  scmPlanContext: vi.fn(async () => ({ live: true, summaryPath: "/work", graphPath: "/work" })),
  fsWarmIndex: vi.fn(async () => null),
  paletteQuery: vi.fn(),
  paletteRecordUse: vi.fn(async () => null),
  scmOpen: vi.fn(async () => ({ summaryTopic: "git:1", repoRoot: "/work" })),
  ptyShellName: vi.fn(async () => "sh"),
  ptyListShells: vi.fn(async () => []),
  explorerOpen: vi.fn(async () => "root-id"),
  explorerSetExpanded: vi.fn(async () => null),
  explorerSetPreferences: vi.fn(async () => null),
}));

vi.mock("@/core/commands", () => ({
  commands: ipc,
  setRenderedWorkspaceStamp: vi.fn(),
  renderedWorkspaceStamp: vi.fn(() => null),
  useWorkspaceStamp: vi.fn(() => () => null),
}));

vi.mock("@/core/state", () => {
  // placeholder, replaced in beforeEach via vi.mocked? We'll define factory reading globals.
  return {
    useTopic: vi.fn(),
    useStateStreamToken: () => () => "session",
  };
});

// Signals shared with tests.
let workspaceSignal: ReturnType<typeof createSignal<any>>;
let tabsSignal: ReturnType<typeof createSignal<any[]>>;
let activeSignal: ReturnType<typeof createSignal<number>>;
let spaceIdSignal: ReturnType<typeof createSignal<string>>;
let nodesSignal: ReturnType<typeof createSignal<Record<string, any>>>;
let metaSignal: ReturnType<typeof createSignal<any>>;

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(72);
  localStorage.clear();
  workspaceSignal = createSignal({ activeId: "a", spaces: [{ id: "a", name: "Project", root: "/work", env: { kind: "local" } }] });
  tabsSignal = createSignal([
    { id: 1, kind: "editor", title: "File 1", path: "/work/1.txt", preview: false, cold: false, dirty: false, overrideLanguage: null },
  ]);
  activeSignal = createSignal(1);
  spaceIdSignal = createSignal("a");
  nodesSignal = createSignal<Record<string, any>>({});
  metaSignal = createSignal<any>({ root: "/work", expanded: [], preferences: { showHidden: false, gitDecorations: true } });

  // reset nodes
  const root = "/work";
  const file = "/work/file.txt";
  nodesSignal[1]({
    [root]: { entry: { name: "work", kind: "dir", gitignored: false, size: 0, mtime: 0 }, children: [file], error: null, gitStatus: null },
    [file]: { entry: { name: "file.txt", kind: "file", gitignored: false, size: 0, mtime: 0 }, children: null, error: null, gitStatus: null },
  });
  metaSignal[1]({ root, expanded: [], preferences: { showHidden: false, gitDecorations: true } });

  workspaceSignal[1]({ activeId: spaceIdSignal[0](), spaces: [{ id: spaceIdSignal[0](), name: "Project", root: "/work", env: { kind: "local" } }] });

  vi.mocked(useTopic as any).mockImplementation((name: string) => {
    if (name === "workspace")
      return {
        get value() {
          const sid = spaceIdSignal[0]();
          return { activeId: sid, spaces: [{ id: sid, name: "Project", root: "/work", env: { kind: "local" } }] };
        },
      };
    if (name.startsWith("space:"))
      return {
        get value() {
          return {
            tabs: tabsSignal[0](),
            tabMru: tabsSignal[0]().map((t: any) => t.id),
            activeTabId: activeSignal[0](),
          };
        },
      };
    if (name === "explorer:root-id" || name.startsWith("explorer:root-id"))
      return {
        get value() {
          return name.endsWith(":meta") ? metaSignal[0]() : nodesSignal[0]();
        },
      };
    return {} as any;
  });

  (ipc.workspaceCommand as any).mockImplementation(async (arg?: any) => {
    if (arg?.kind === "openTab") return 2;
    if (arg?.kind === "focusTab") {
      activeSignal[1](arg.tabId);
      return null;
    }
    return null;
  });
  ipc.explorerOpen.mockResolvedValue("root-id");
  ipc.explorerSetExpanded.mockResolvedValue(null);
  ipc.explorerSetPreferences.mockResolvedValue(null);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function divider() {
  return screen.queryByRole("separator", { name: "Resize split view" });
}

it("a: open to the side stays split when tab enters state later", async () => {
  render(() => <App registry={{ editor: () => null }} />);
  const btn = await screen.findByTestId("mock-open-to-side");
  fireEvent.click(btn);
  await waitFor(() => {
    const calls = (ipc.workspaceCommand as any).mock.calls.map((c: any[]) => c[0]);
    expect(
      calls.some(
        (c: any) =>
          c?.kind === "openTab" &&
          c?.spaceId === "a" &&
          c?.activate === false &&
          c?.tab?.kind === "editor" &&
          c?.tab?.path === "/work/file.txt",
      ),
    ).toBe(true);
  });
  flush();
  await new Promise((r) => setTimeout(r, 0));
  flush();
  // now tab enters state later
  tabsSignal[1]([
    { id: 1, kind: "editor", title: "File 1", path: "/work/1.txt", preview: false, cold: false, dirty: false, overrideLanguage: null },
    { id: 2, kind: "editor", title: "file.txt", path: "/work/file.txt", preview: false, cold: false, dirty: false, overrideLanguage: null },
  ]);
  flush();
  await waitFor(() => expect(divider()).not.toBeNull());
});

it("b: closing right tab removes split", async () => {
  tabsSignal[1]([
    { id: 1, kind: "editor", title: "File 1", path: "/work/1.txt", preview: false, cold: false, dirty: false, overrideLanguage: null },
    { id: 2, kind: "editor", title: "File 2", path: "/work/2.txt", preview: false, cold: false, dirty: false, overrideLanguage: null },
  ]);
  activeSignal[1](1);
  // create split via tab context menu
  render(() => <App registry={{ editor: () => null }} />);
  const tab = await screen.findByRole("tab", { name: "File 1" });
  fireEvent.contextMenu(tab);
  const splitItem = await screen.findByText("Split right");
  fireEvent.click(splitItem);
  await waitFor(() => expect(divider()).not.toBeNull());
  // close right tab (remove from state)
  tabsSignal[1]([
    { id: 1, kind: "editor", title: "File 1", path: "/work/1.txt", preview: false, cold: false, dirty: false, overrideLanguage: null },
  ]);
  flush();
  await waitFor(() => expect(divider()).toBeNull());
});

it("d: right tab becoming active removes split", async () => {
  tabsSignal[1]([
    { id: 1, kind: "editor", title: "File 1", path: "/work/1.txt", preview: false, cold: false, dirty: false, overrideLanguage: null },
    { id: 2, kind: "editor", title: "File 2", path: "/work/2.txt", preview: false, cold: false, dirty: false, overrideLanguage: null },
  ]);
  activeSignal[1](1);
  render(() => <App registry={{ editor: () => null }} />);
  const tab = await screen.findByRole("tab", { name: "File 1" });
  fireEvent.contextMenu(tab);
  const splitItem = await screen.findByText("Split right");
  fireEvent.click(splitItem);
  await waitFor(() => expect(divider()).not.toBeNull());
  activeSignal[1](1);
  flush();
  await waitFor(() => expect(divider()).toBeNull());
});

it("c: split is per space", async () => {
  tabsSignal[1]([
    { id: 1, kind: "editor", title: "File 1", path: "/work/1.txt", preview: false, cold: false, dirty: false, overrideLanguage: null },
    { id: 2, kind: "editor", title: "File 2", path: "/work/2.txt", preview: false, cold: false, dirty: false, overrideLanguage: null },
  ]);
  activeSignal[1](1);
  render(() => <App registry={{ editor: () => null }} />);
  const tab = await screen.findByRole("tab", { name: "File 1" });
  fireEvent.contextMenu(tab);
  const splitItem = await screen.findByText("Split right");
  fireEvent.click(splitItem);
  await waitFor(() => expect(divider()).not.toBeNull());
  // switch space
  spaceIdSignal[1]("b");
  // ensure workspace signal updates
  flush();
  await waitFor(() => expect(divider()).toBeNull());
  // switch back
  spaceIdSignal[1]("a");
  flush();
  await waitFor(() => expect(divider()).not.toBeNull());
});

it("e: divider pointer release cleans up", async () => {
  tabsSignal[1]([
    { id: 1, kind: "editor", title: "File 1", path: "/work/1.txt", preview: false, cold: false, dirty: false, overrideLanguage: null },
    { id: 2, kind: "editor", title: "File 2", path: "/work/2.txt", preview: false, cold: false, dirty: false, overrideLanguage: null },
  ]);
  activeSignal[1](1);
  const view = render(() => <App registry={{ editor: () => null }} />);
  const tab = await screen.findByRole("tab", { name: "File 1" });
  fireEvent.contextMenu(tab);
  const splitItem = await screen.findByText("Split right");
  fireEvent.click(splitItem);
  await waitFor(() => expect(divider()).not.toBeNull());
  const sep = divider()!;
  fireEvent.pointerDown(sep, { button: 0, clientX: 100 });
  // drag changes cursor
  expect(document.body.style.cursor).toBe("col-resize");
  fireEvent.pointerMove(window, { clientX: 140 });
  expect(document.body.style.cursor).toBe("col-resize");
  // unmount while still dragging
  view.unmount();
  flush();
  expect(document.body.style.cursor).not.toBe("col-resize");
  // subsequent pointermove has no effect
  fireEvent.pointerMove(window, { clientX: 200 });
  expect(document.body.style.cursor).not.toBe("col-resize");
});

it("moves the explorer with the terminal while git and authorization keep the Space folder", async () => {
  const terminal = (id: number, cwd: string) => ({
    id, kind: "terminal", title: "shell", cwd, blocks: false, private: false,
    tree: { kind: "leaf", id, cwd }, activeLeafId: id,
  });
  tabsSignal[1]([terminal(1, "/work/src"), terminal(2, "/etc")]);
  const view = render(() => <App />);
  await vi.dynamicImportSettled();
  const shown = async () => (await view.findByTestId("mock-open-to-side")).dataset.root;
  const gitRoots = () =>
    (ipc.scmPlanContext.mock.calls as unknown as [string, string, { explorerRoot: string }][])
      .map(([, , input]) => input.explorerRoot);
  expect(await shown()).toBe("/work/src");
  const mounted = view.getByTestId("mock-open-to-side");
  activeSignal[1](2);
  flush();
  expect(await shown()).toBe("/work");
  // The same explorer moved; it was not built again.
  expect(view.getByTestId("mock-open-to-side")).toBe(mounted);
  expect(gitRoots().length).toBeGreaterThan(0);
  expect(new Set(gitRoots())).toEqual(new Set(["/work"]));
});
