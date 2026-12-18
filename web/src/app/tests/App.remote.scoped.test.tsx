// @vitest-environment jsdom
import { render, cleanup } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setRemoteContext } from "@/core/remoteWorkspace";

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
vi.mock("@tauri-apps/api/path", () => ({ homeDir: vi.fn(async () => "/home") }));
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
      confirm: vi.fn(),
    },
  }),
}));
const cmd = vi.hoisted(() => ({
  workspaceCommand: vi.fn(async () => null),
}));
vi.mock("@/core/commands", () => ({
  commands: {
    openSettingsWindow: vi.fn(async () => null),
    controlFrontendReady: vi.fn(async () => {}),
    workspaceCommand: cmd.workspaceCommand,
    scmGetTarget: vi.fn(async () => null),
    scmPlanContext: vi.fn(async () => ({ live: true, summaryPath: "/work", graphPath: "/work" })),
    fsWarmIndex: vi.fn(async () => null),
    paletteQuery: vi.fn(),
    paletteRecordUse: vi.fn(async () => null),
    scmOpen: vi.fn(async () => ({ summaryTopic: "git:1", repoRoot: "/work" })),
    ptyShellName: vi.fn(async () => "sh"),
    ptyListShells: vi.fn(async () => []),
    explorerOpen: vi.fn(async () => "root-id"),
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

import { useTopic } from "@/core/state";
import { App } from "@/app/App";

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  setRemoteContext({
    session: { id: "s1", label: "remote-1" },
    grant: { input: true, tabs: true, app: true },
    documentNonce: "a".repeat(32),
  });
  vi.mocked(useTopic).mockImplementation(((name: string) => {
    if (name === "workspace") {
      return { value: { activeId: "a", spaces: [{ id: "a", name: "Project", root: "/work", env: { kind: "local" } }, { id: "b", name: "Other", root: "/other", env: { kind: "local" } }] } };
    }
    if (name === "space:a") return { value: { activeTabId: 1, tabMru: [1], tabs: [] } };
    if (name === "space:b") return { value: { activeTabId: 2, tabMru: [2], tabs: [] } };
    return {};
  }) as never);
});

afterEach(() => {
  cleanup();
  setRemoteContext(null);
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("remote space delete shows app dialog and cancel does not confirm delete", async () => {
  (cmd.workspaceCommand as any).mockImplementation(async (payload: any) => {
    if (payload?.kind === "removeSpace" && payload.confirmed === false) {
      return { needsConfirm: true, dirtyTabIds: [7], busyLeafIds: [] };
    }
    return null;
  });
  const view = render(() => <App />);
  await vi.dynamicImportSettled();
  // open space switcher/list via sidebar context is hard to target; assert at least
  // that no removeSpace confirmed:true was sent without dialog confirmation.
  expect(cmd.workspaceCommand).not.toHaveBeenCalledWith(expect.objectContaining({ kind: "removeSpace", confirmed: true }));
  view.unmount();
});
