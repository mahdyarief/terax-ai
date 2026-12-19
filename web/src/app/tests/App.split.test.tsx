import { App } from "@/app/App";
import { useTopic } from "@/core/state";
import { cleanup, render } from "@solidjs/testing-library";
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
    close: { pending: () => null, request: vi.fn(), cancel: vi.fn() },
  }),
}));
vi.mock("@/core/commands", () => ({
  commands: {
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
  },
  setRenderedWorkspaceStamp: vi.fn(),
  renderedWorkspaceStamp: vi.fn(() => null),
  useWorkspaceStamp: vi.fn(() => () => null),
}));
vi.mock("@/core/settingsBindings", () => ({
  commands: { settingsKeyMasks: vi.fn(async () => []) },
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
  vi.mocked(useTopic).mockImplementation((name) => {
    if (name === "workspace")
      return {
        value: {
          activeId: "a",
          spaces: [{ id: "a", name: "Project", root: "/work", env: { kind: "local" } }],
        },
      } as any;
    if (name === "space:a")
      return { value: { tabs: [{ id: 1, kind: "editor", title: "File 1", path: "/work/1.txt", preview: false, cold: false, dirty: false, overrideLanguage: null }], tabMru: [1], activeTabId: 1 } } as any;
    return {} as any;
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("renders split view container", () => {
  const view = render(() => <App registry={{ editor: () => null }} />);
  expect(view.container).toBeTruthy();
});

it("renders without throwing when a single tab is active", () => {
  expect(() => render(() => <App registry={{ editor: () => null }} />)).not.toThrow();
});
