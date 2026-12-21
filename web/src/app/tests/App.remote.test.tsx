// @vitest-environment jsdom
import { App } from "@/app/App";
import { setRemoteContext } from "@/core/remoteWorkspace";
import { useTopic } from "@/core/state";
import { cleanup, fireEvent, render } from "@solidjs/testing-library";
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
vi.mock("@/core/state", () => ({
  useTopic: vi.fn(),
  useStateStreamToken: () => () => "session",
}));
vi.mock("@/features/settings/appearance/themeEditBridge", () => ({
  installThemeEditing: vi.fn(),
}));
vi.mock("@/app/windowLifecycle", () => ({
  createWindowLifecycle: () => ({
    close: {
      pending: () => null,
      request: vi.fn(),
      cancel: vi.fn(),
    },
  }),
}));
const openExplorer = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock("@/core/commands", () => ({
  commands: {
    openSettingsWindow: vi.fn(async () => null),
    controlFrontendReady: vi.fn(async () => {}),
    workspaceCommand: vi.fn(async () => null),
    scmGetTarget: vi.fn(async () => null),
    scmPlanContext: vi.fn(async () => ({
      live: true,
      summaryPath: "/work",
      graphPath: "/work",
    })),
    fsWarmIndex: vi.fn(async () => null),
    paletteQuery: vi.fn(),
    paletteRecordUse: vi.fn(async () => null),
    scmOpen: vi.fn(async () => ({ summaryTopic: "git:1", repoRoot: "/work" })),
    ptyShellName: vi.fn(async () => "sh"),
    ptyListShells: vi.fn(async () => []),
    // A terminal cwd outside the space root must not leak into the remote explorer.
    explorerOpen: vi.fn(async (...args: unknown[]) => {
      openExplorer.calls.push(args);
      return "root-id";
    }),
  },
  setRenderedWorkspaceStamp: vi.fn(),
  renderedWorkspaceStamp: vi.fn(() => null),
  useWorkspaceStamp: vi.fn(() => () => null),
}));
vi.mock("@/core/settingsBindings", () => ({
  commands: { settingsKeyMasks: vi.fn(async () => []) },
}));
vi.mock("@/web/remoteApi", () => ({
  scmOpenScoped: vi.fn(async () => null),
  fsReadFileScoped: vi.fn(async () => null),
  fsListDirsScoped: vi.fn(async () => null),
  gitDiffScoped: vi.fn(async () => null),
  sysResourceSnapshot: vi.fn(async () => null),
}));

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
  setRemoteContext({
    session: { id: "s1", label: "remote-1" },
    grant: { input: true, tabs: true, app: true },
    documentNonce: "a".repeat(32),
  });
  vi.mocked(useTopic).mockImplementation(((name: string) => {
    if (name === "workspace") {
      return {
        value: {
          activeId: "a",
          spaces: [
            { id: "a", name: "Project", root: "/work", env: { kind: "local" } },
          ],
        },
      };
    }
    if (name === "space:a") {
      return { value: { activeTabId: 1, tabMru: [1], tabs: [] } };
    }
    return {};
  }) as never);
});

afterEach(() => {
  cleanup();
  setRemoteContext(null);
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("remote /app/ opens palette and settings and shows the default sidebar views", async () => {
  const view = render(() => <App />);
  await vi.dynamicImportSettled();

  // As in the React app: the palette opens, Settings opens as #settings.
  const palette = view.getByRole("button", { name: "Command palette" });
  const settings = view.getByRole("button", { name: "Settings" });
  expect((palette as HTMLButtonElement).disabled).toBe(false);
  expect((settings as HTMLButtonElement).disabled).toBe(false);
  settings.click();
  expect(location.hash).toBe("#settings");
  location.hash = "";

  const files = view.getByRole("button", { name: "Files" });
  const git = view.getByRole("button", { name: "Git" });
  const labels = [
    ...view.container.querySelectorAll("button[aria-pressed]"),
  ].map((button) => button.getAttribute("aria-label"));
  expect(labels).toEqual(["Files", "Git", "Problems", "Agents", "Diagrams", "Desktop"]);
  expect(files.getAttribute("aria-pressed")).toBe("true");
  expect(git.getAttribute("aria-pressed")).toBe("false");
  expect(view.queryByRole("button", { name: "Panels" })).toBeNull();
});

it("remote /app/ opens the explorer at the space root, not the terminal cwd", async () => {
  vi.mocked(useTopic).mockImplementation(((name: string) => {
    if (name === "workspace") {
      return {
        value: {
          activeId: "a",
          spaces: [
            { id: "a", name: "Project", root: "/work", env: { kind: "local" } },
          ],
        },
      };
    }
    if (name === "space:a") {
      return {
        value: {
          activeTabId: 1,
          tabMru: [1],
          tabs: [
            {
              id: 1,
              kind: "terminal",
              title: "shell",
              tree: { kind: "leaf", id: 1, cwd: "/home" },
              activeLeafId: 1,
            },
          ],
        },
      };
    }
    return {};
  }) as never);
  const view = render(() => <App />);
  await vi.dynamicImportSettled();
  await vi.waitFor(() => expect(openExplorer.calls.length).toBeGreaterThan(0));
  for (const call of openExplorer.calls) expect(call[1]).toBe("/work");
  view.unmount();
});

it("remote /app/ shows the App/Monitor switch", async () => {
  const view = render(() => <App />);
  await vi.dynamicImportSettled();
  const group = await view.findByRole("radiogroup", { name: "Remote view" });
  expect(group).toBeTruthy();
  expect(
    view.getByRole("radio", { name: "App" }).getAttribute("aria-checked"),
  ).toBe("true");
  expect(view.getByRole("radio", { name: "Monitor" })).toBeTruthy();
});

it("remote /app/ Git view renders the read-only notice instead of an empty panel", async () => {
  const view = render(() => <App />);
  await vi.dynamicImportSettled();
  fireEvent.click(view.getByRole("button", { name: "Git" }));
  flushSidebar(view);
  expect(await view.findByText("Source Control")).toBeTruthy();
  expect(
    await view.findByText("The active workspace is not inside a Git repository."),
  ).toBeTruthy();
});

function flushSidebar(view: ReturnType<typeof render>) {
  // Sidebar view changes render on the next microtask.
  const panel = view.container.querySelector(".terax-panel-in");
  expect(panel).toBeTruthy();
}
