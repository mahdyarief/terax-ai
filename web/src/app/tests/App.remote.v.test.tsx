// @vitest-environment jsdom
import { App } from "@/app/App";
import { setRemoteContext } from "@/core/remoteWorkspace";
import { useTopic } from "@/core/state";
import { commands } from "@/core/commands";
import { toast } from "@/ui/toast";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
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
vi.mock("@/ui/toast", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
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
    hostSetEnabled: vi.fn(async () => null),
    explorerOpen: vi.fn(async () => "root-id"),
  },
  setRenderedWorkspaceStamp: vi.fn(),
  renderedWorkspaceStamp: vi.fn(() => null),
  useWorkspaceStamp: vi.fn(() => () => null),
}));
vi.mock("@/core/settingsBindings", () => ({
  commands: { settingsKeyMasks: vi.fn(async () => [true]) },
}));
vi.mock("@/web/remoteApi", () => ({
  scmOpenScoped: vi.fn(async () => null),
  fsReadFileScoped: vi.fn(async () => null),
  fsListDirsScoped: vi.fn(async () => null),
  gitDiffScoped: vi.fn(async () => null),
  sysResourceSnapshot: vi.fn(async () => null),
}));

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  setRemoteContext({ session: { id: "s1", label: "remote-1" }, grant: { input: true, tabs: true, app: true }, documentNonce: "a".repeat(32) });
  vi.mocked(useTopic).mockImplementation(((name: string) => {
    if (name === "workspace") {
      return { value: { activeId: "a", spaces: [{ id: "a", name: "Project", root: "/work", env: { kind: "local" } }, { id: "b", name: "Other", root: "/work2", env: { kind: "local" } }] } };
    }
    if (name === "space:a") {
      return { value: { activeTabId: 1, tabMru: [1], tabs: [] } };
    }
    if (name === "settings") {
      return { value: { customEndpoints: [{ baseURL: "http://x", modelId: "m" }] } };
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

it("remote /app/ remove space sends removeSpace once without confirm dialog", async () => {
  render(() => <App />);
  await vi.dynamicImportSettled();
  fireEvent.keyDown(window, { key: "s", shiftKey: true, ctrlKey: true });
  const dialog = await screen.findByRole("dialog", { name: "Spaces" });
  const del = within(dialog).getAllByLabelText("Delete space")[0];
  fireEvent.click(del);
  await vi.waitFor(() =>
    expect(vi.mocked(commands.workspaceCommand)).toHaveBeenCalledTimes(1),
  );
  expect(vi.mocked(commands.workspaceCommand)).toHaveBeenCalledWith({
    kind: "removeSpace",
    spaceId: "a",
  });
  // no confirm dialog
  expect(screen.queryByRole("dialog", { name: /confirm/i })).toBeNull();
});

it("remote /app/ remove space server rejection shows toast", async () => {
  vi.mocked(commands.workspaceCommand).mockRejectedValueOnce(new Error("nope"));
  render(() => <App />);
  await vi.dynamicImportSettled();
  fireEvent.keyDown(window, { key: "s", shiftKey: true, ctrlKey: true });
  const dialog = await screen.findByRole("dialog", { name: "Spaces" });
  const del = within(dialog).getAllByLabelText("Delete space")[0];
  fireEvent.click(del);
  await vi.waitFor(() =>
    expect(vi.mocked(toast.error)).toHaveBeenCalled(),
  );
});

it("remote /app/ toggles AI panel", async () => {
  const view = render(() => <App />);
  await vi.dynamicImportSettled();
  expect(view.queryByLabelText("Close AI panel")).toBeNull();
  const btn = view.getByTitle("Open AI agent");
  fireEvent.click(btn);
  await vi.waitFor(() => expect(view.getByLabelText("Close AI panel")).toBeTruthy());
  view.unmount();
});
