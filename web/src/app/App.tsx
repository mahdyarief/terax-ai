import { CloseDialog, Prompt } from "@/app/CloseDialog";
import type { ClosePlan } from "@/core/commands";
import { reportError } from "@/app/close";
import { providerAvailability } from "@/app/providerAvailability";
import { repositorySummary } from "@/app/repositorySummary";
import {
  AfterFirstShow,
  FileExplorer,
  GitDiffPane,
  GitHistoryPane,
  SourceControlPanel,
} from "@/app/repositoryViews";
import { createTabSwitcher } from "@/app/TabSwitcher";
import { installThemeEditing } from "@/app/theme-editing/themeEditBridge";
import { createWindowLifecycle } from "@/app/windowLifecycle";
import {
  type AgentEntity_Serialize,
  type AgentsSummary_Serialize,
  type Attachment,
  type CloseTarget,
  commands,
  type OpenTab_Deserialize,
  type PaneAction_Deserialize,
  renderedWorkspaceStamp,
  type ShellInfo,
  type Settings_Serialize,
  type Tab_Serialize,
  type WorkspaceCommand_Deserialize,
  type WorkspaceEnv,
} from "@/core/commands";
import { IS_WINDOWS, KEY_SEP } from "@/core/platform";
import { pathBasename } from "@/core/pathParent";
import { getRemoteContext, isRemoteWorkspace } from "@/core/remoteWorkspace";
import { useStateStreamToken, useTopic } from "@/core/state";
import { workspaceTopics } from "@/core/workspace";
import { createAgentDecisionReadiness } from "@/features/agents";
import { loadBenchBridge } from "@/features/bench";
import { loadChatIntegrations, loadChatSurface } from "@/features/chat";
import {
  AgentRunBridge,
  LocalAgentNotificationsBridge,
} from "@/features/chat/bridges";
import { AiMiniWindow } from "@/features/chat/AiMiniWindow";
import { AiStatusBarControls } from "@/features/chat/AiStatusBarControls";
import { SelectionAskAi } from "@/features/chat/SelectionAskAi";
import { useSelectionAskAi } from "@/features/chat/useSelectionAskAi";
import { installControlBridge } from "@/features/control";
import type { InlineCompletionProvider } from "@/features/editor";
import { editorRegistry } from "@/features/editor";
import type { FileExplorerHandle } from "@/features/explorer";
import { Header } from "@/features/header";
import {
  activeTerminalCwd,
  type InputMode,
  WorkspaceInputBar,
} from "@/features/input-bar";
import { LspProvider, loadLspStatusPill } from "@/features/lsp";
import { loadWorkspacePalette } from "@/features/palette";
import {
  capturePaneBounds,
  createEditorOpener,
  createPaneRuntime,
  PaneContent,
  type PaneContentData,
  type PaneContentRegistry,
  PaneTree,
} from "@/features/panes";
import { previewRegistry } from "@/features/preview";
import { isAllowedPreviewUrl } from "@/features/preview/lib/previewUrl";
import { setPreviewNavigator } from "@/features/preview/lib/navigator";
import {
  installShortcuts,
  type ShortcutHandlers,
  SHELL_KEYS,
  shellShortcutDisabled,
  shortcutLabel,
  tabDigit,
} from "@/features/shortcuts";
import { createSidebar, Sidebar, type SidebarView } from "@/features/sidebar";
import {
  diagnosticsByPath,
  problemCount,
} from "@/features/editor/lib/diagnosticsStore";
import { SpaceSwitcher } from "@/features/spaces";
import { StatusBar } from "@/features/statusbar";
import {
  folderName,
  openSshPicker,
  setSshFolderHandler,
} from "@/features/ssh/connections";
import { dyPrefs } from "@/core/dyPrefs";
import { useNarrowViewport } from "@/core/useNarrowViewport";
import { usePresence } from "@/lib/usePresence";
import { isRemoteRuntime } from "@/lib/remoteRuntime";
import {
  remoteScmSummarySignal,
  useRemoteScm,
} from "@/features/web-remote/remoteScm";
import type {
  RemoteAccessBridge,
  RemoteAccessInfo,
} from "@/features/web-remote/RemoteAccessPill";
const TransferToast = lazy(() => import("@/features/web-remote/transfers/TransferToast"), {
  export: "TransferToast",
});
import { loadAgentLauncher, TabBar } from "@/features/tabs";
import { planSplitRight, reconcileSecondary, slotOf, slotStyle, withSecondary } from "@/features/tabs/splitView";


import type { createTerminalFeature } from "@/features/terminal";
import {
  loadTerminalDiagnostics,
  terminalDiagnosticsEnabled,
} from "@/features/terminal";
const HostBridge = lazy(() => import("@/features/terminal/lib/HostBridge"), {
  export: "HostBridge",
});
const UpdaterNotice = lazy(() =>
  import("@/features/updater").then((m) => ({ default: m.UpdaterNotice })),
);
import { Button } from "@/ui/button";
import { Dialog } from "@/ui/dialog";
import { Icon } from "@/ui/Icon";
import {
  AlertCircleIcon,
  Loading03Icon,
  Message01Icon,
} from "@hugeicons/core-free-icons";
import { isTauri, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { homeDir } from "@tauri-apps/api/path";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Loading,
  lazy,
  onCleanup,
  Show,
} from "solid-js";

const LspStatusPill = lazy(loadLspStatusPill, {
  export: "LspStatusPill",
});

// Remote terminal pulls in the adapted ghostty model; keep it out of the
// native startup graph.
const TabSwitcherHud = lazy(() => import("@/app/TabSwitcherHud"));
const DiagramPanel = lazy(() => import("@/features/diagram/DiagramPanel"));
const WorkerPanel = lazy(() => import("@/features/orchestration/WorkerPanel"));
const WorkspaceAgents = lazy(() => import("@/features/sidebar/WorkspaceAgents"));
const RemoteTerminalView = lazy(() => import("@/web/terminal/RemoteTerminal"), {
  export: "RemoteTerminalView",
});

const RemoteSettings = lazy(() => import("@/features/settings"), {
  export: "SettingsWindow",
});
// The four remote-only panels share one chunk (`panels.ts`) so their dialog
// chrome is compressed once; each entry still lazy-loads only when used.
const RemoteStatusControls = lazy(
  () => import("@/features/web-remote/panels"),
  { export: "RemoteStatusControls" },
);
const RemoteAccessPill = lazy(() => import("@/features/web-remote/panels"), {
  export: "RemoteAccessPill",
});
const RemoteDrawer = lazy(() => import("@/features/web-remote/panels"), {
  export: "RemoteDrawer",
});
const SshStatusItems = lazy(() => import("@/features/ssh/SshStatusItems"), {
  export: "SshStatusItems",
});
const DesktopTabsPanel = lazy(() => import("@/features/web-remote/panels"), {
  export: "DesktopTabsPanel",
});
const ProblemsPanel = lazy(() => import("@/features/web-remote/panels"), {
  export: "ProblemsPanel",
});
const BrowserFolderPicker = lazy(() => import("@/features/web-remote/panels"), {
  export: "BrowserFolderPicker",
});

const NewFileDialog = lazy(() => import("@/app/NewFileDialog"), {
  export: "NewFileDialog",
});
const RemoteGate = lazy(() => import("@/features/ssh/RemoteGate"), {
  export: "RemoteGate",
});
const SshDialogs = lazy(() => import("@/features/ssh/SshDialogs"), {
  export: "SshDialogs",
});

const AgentLauncher = lazy(loadAgentLauncher, { export: "AgentLauncher" });
const AgentLauncherPopover = lazy(() => import("@/ui/AnchoredPopover"));
const ChatSurface = lazy(loadChatSurface);
const WorkspacePalette = lazy(loadWorkspacePalette);
const BenchBridge = __TERAX_BENCH__ ? lazy(loadBenchBridge) : null;

function filePath(tab?: Tab_Serialize) {
  if (tab?.kind === "editor" || tab?.kind === "markdown") return tab.path;
  if (tab?.kind !== "git-diff" && tab?.kind !== "git-commit-file") return null;
  return /^([A-Za-z]:|\/|\\)/.test(tab.path)
    ? tab.path
    : `${tab.repoRoot.replace(/[\\/]+$/, "")}/${tab.path}`;
}

async function runPaneAction(action: () => void | Promise<void>) {
  try {
    await action();
  } catch (error) {
    reportError(error);
  }
}

export function App(props: {
  registry?: PaneContentRegistry;
  terminals?: typeof createTerminalFeature;
  tabs?: typeof import("@/web/tabs");
  completeInline?: InlineCompletionProvider;
  reviewWrite?: (approvalId: string, approved: boolean) => Promise<void>;
  spaceWindowId?: string | null;
}) {
  const remote = isRemoteWorkspace();
  const remoteContext = remote ? getRemoteContext() : null;
  const native = isTauri() && !remote;
  const windowLabel = props.spaceWindowId
    ? `space-${props.spaceWindowId}`
    : remote
      ? (getRemoteContext()?.session.label ?? "remote-0")
      : "main";
  const narrow = useNarrowViewport();
  // /app/ on a phone swaps the resizable sidebar for a drawer (§8.2).
  const drawerMode = () => remote && narrow();
  const [drawer, setDrawer] = createSignal(false);
  const remoteAccessBridge: RemoteAccessBridge = {
    invoke: (cmd, args) => invoke(cmd, args),
    listen: async (onInfo) =>
      listen<RemoteAccessInfo>("terax:remote-access", (event) =>
        onInfo(event.payload),
      ),
    openSettings: () => settings("remote"),
  };
  const workspaceAvailable = native || remote;
  const { workspace, space } = workspaceTopics(workspaceAvailable, props.spaceWindowId);
  installThemeEditing({ native, workspace, space, reportError });
  const scopedTabs =
    remote && remoteContext && props.tabs
      ? props.tabs.createTabsSnapshot({
          session: remoteContext.session.id,
          documentNonce: remoteContext.documentNonce,
        })
      : undefined;
  const remoteGrant = remoteContext?.grant ?? {
    input: false,
    tabs: false,
    app: false,
  };
  let transferAbort: AbortController | null = null;
  const [transferState, setTransferState] = createSignal<{
    name: string;
    done: number;
    total: number;
    startedAt: number;
    status: "uploading" | "copying" | "done" | "error" | "cancelled";
    message?: string;
  } | null>(null);
  const [transferNow, setTransferNow] = createSignal(Date.now());
  createEffect(
    () => transferState(),
    (t) => {
      if (!t || (t.status !== "uploading" && t.status !== "copying")) return;
      const id = setInterval(() => setTransferNow(Date.now()), 500);
      onCleanup(() => clearInterval(id));
    },
  );
  const transferBridge = remote
    ? {
        async upload(files: File[], destDir: string) {
          if (transferAbort) throw new Error("A transfer is already running");
          const controller = new AbortController();
          transferAbort = controller;
          const { planFromFiles } = await import(
            "@/features/web-remote/transfers/uploadPlan"
          );
          const plan = planFromFiles(files);
          const firstName = plan.files[0]?.path.split("/").pop();
          const name =
            plan.files.length === 1
              ? firstName || plan.files[0].path
              : plan.files.length > 1
                ? `${plan.files.length} files`
                : plan.dirs[0]?.split("/").pop() || "folder";
          const total = plan.files.reduce((sum, file) => sum + file.size, 0);
          const startedAt = Date.now();
          setTransferNow(startedAt);
          setTransferState({ name, done: 0, total, startedAt, status: "uploading" });
          try {
            const { runUpload } = await import(
              "@/features/web-remote/transfers/upload"
            );
            await runUpload(plan, destDir, {
              workspace: environment(),
              signal: controller.signal,
              onProgress: ({ done, total: t }) =>
                setTransferState((current) =>
                  current ? { ...current, done, total: t } : current,
                ),
            });
            setTransferState((current) =>
              current
                ? { ...current, done: total, status: "done", message: `In ${destDir}` }
                : current,
            );
            return { failed: [] as string[] };
          } catch (error) {
            const aborted =
              (error as { name?: string })?.name === "AbortError" ||
              controller.signal.aborted;
            setTransferState((current) =>
              current
                ? {
                    ...current,
                    status: aborted ? "cancelled" : "error",
                    message: aborted
                      ? "Nothing was written to the folder."
                      : String((error as Error)?.message ?? error),
                  }
                : current,
            );
            throw error;
          } finally {
            if (transferAbort === controller) transferAbort = null;
          }
        },
        async downloadFile(path: string) {
          const { downloadPaths } = await import(
            "@/features/web-remote/transfers/download"
          );
          await downloadPaths([path], environment());
        },
        async downloadZip(paths: string[]) {
          const { downloadPaths } = await import(
            "@/features/web-remote/transfers/download"
          );
          await downloadPaths(paths, environment());
        },
        cancel() {
          transferAbort?.abort();
          transferAbort = null;
        },
      }
    : null;
  function serveWithLiveServer(path: string) {
    void (async () => {
      const { liveServerUrl, useLiveServerStore } = await import(
        "@/features/live-server/liveServer"
      );
      try {
        const server = await useLiveServerStore
          .getState()
          .start(path, { workspace: environment() });
        open({ kind: "preview", url: liveServerUrl(server, path) });
      } catch (e) {
        reportError(e);
      }
    })();
  }
  const prefs = native
    ? (useTopic("settings") as { value?: Settings_Serialize })
    : undefined;
  // /app/ reads the agent start commands for its launcher; nothing else of
  // the desktop's settings applies to the browser page.
  const remotePrefs = remote
    ? (useTopic("settings") as { value?: Settings_Serialize })
    : undefined;
  if (native && terminalDiagnosticsEnabled()) {
    void loadTerminalDiagnostics()
      .then(({ installTerminalDiagnostics }) =>
        installTerminalDiagnostics(
          () => prefs?.value?.terminalRenderer ?? "auto",
        ),
      )
      .catch(reportError);
  }
  const decisions = remote
    ? (useTopic("cli-decisions") as { value?: import("@/features/header/Header").WebDecision[] })
    : undefined;
  const entities = native
    ? (useTopic("agents") as { value?: Record<string, AgentEntity_Serialize> })
    : undefined;
  const summary = native
    ? (useTopic("agents:summary") as { value?: AgentsSummary_Serialize })
    : undefined;
  const meta = createMemo(() =>
    workspace()?.spaces.find((s) => s.id === workspace()?.activeId),
  );
  const [workerPanelSpace, setWorkerPanelSpace] = createSignal<string>();
  const workerSpace = createMemo(() => {
    const current = meta();
    const bootId = workspace()?.stamp?.bootId;
    const control = current?.orchestration;
    if (!bootId || !current || !control?.enabled) return;
    return {
      name: current.name, spaceId: current.id, bootId,
      activationEpoch: control.activationEpoch,
      key: JSON.stringify([bootId, current.id, control.activationEpoch]),
    };
  });
  const environmentKey = createMemo(() => {
    const env = meta()?.env;
    if (env?.kind === "wsl") return `wsl:${env.distro}`;
    if (env?.kind === "ssh") return `ssh:${env.host}`;
    return env?.kind;
  });
  const environment = createMemo<WorkspaceEnv | undefined>(() => {
    const key = environmentKey();
    return key === "local"
      ? { kind: "local" }
      : key === undefined
        ? undefined
        : key.startsWith("wsl:")
          ? { kind: "wsl", distro: key.slice(4) }
          : { kind: "ssh", host: key.slice(4) };
  });
  const sshHost = () => {
    const env = environment();
    return env?.kind === "ssh" ? env.host : null;
  };
  const active = createMemo(() =>
    space()?.tabs.find((tab) => tab.id === space()?.activeTabId),
  );
  // Split view state, kept per space like React.
  const [secondaryBySpace, setSecondaryBySpace] = createSignal<
    Record<string, number>
  >({});
  const splitSpace = () => meta()?.id ?? "default";
  const rawSecondaryTabId = () => secondaryBySpace()[splitSpace()] ?? null;
  const setSecondaryTabId = (id: number | null) => {
    const space = splitSpace();
    setSecondaryBySpace((map) => withSecondary(map, space, id));
  };
  const [splitRatio, setSplitRatio] = createSignal(0.5);
  const tabsForSplit = (): {
    id: number;
    kind: string;
    spaceId: string;
    title?: string;
    activeLeafId?: number;
  }[] =>
    (space()?.tabs ?? []).map((t) => ({
      id: t.id,
      kind: t.kind,
      spaceId: meta()?.id ?? "default",
      title: t.title,
    }));
  const secondaryTabId = createMemo(() => {
    const raw = rawSecondaryTabId();
    const activeId = space()?.activeTabId ?? 0;
    return reconcileSecondary(tabsForSplit(), activeId, raw);
  });
  const splitTabRight = (tabId: number) => {
    const current = space()?.activeTabId ?? 0;
    const tabs = tabsForSplit();
    const plan = planSplitRight(tabs, current, tabId);
    if (!plan) return;
    if (plan.activeId !== current) {
      if (remote) remoteTabs?.focusTab(plan.activeId);
      else
        void commands.workspaceCommand({ kind: "focusTab", tabId: plan.activeId } as never);
    }
    setSecondaryTabId(plan.secondaryId);
  };
  const closeSplit = () => setSecondaryTabId(null);
  // Keep unseen ids (open-to-side may set before tab appears in state).
  const seenSplitTabs = new Set<number>();
  createEffect(
    () => space()?.tabs,
    (tabs) => {
      for (const t of tabs ?? []) seenSplitTabs.add(t.id);
    },
  );
  createEffect(
    () => ({ raw: rawSecondaryTabId(), rec: secondaryTabId() }),
    ({ raw, rec }) => {
      if (raw !== null && rec === null && seenSplitTabs.has(raw))
        setSecondaryBySpace((m) => withSecondary(m, splitSpace(), null));
    },
  );
  const paneRuntime = createPaneRuntime(active, () => meta()?.id);
  if (native) {
    installControlBridge({
      secondary: !!props.spaceWindowId,
      ready: () => workspace()?.activeId != null,
      navigate: paneRuntime.navigateEditor,
    });
  }
  const cwd = createMemo(() => activeTerminalCwd(active()));
  const activeTerminal = () => {
    const tab = active();
    return tab?.kind === "terminal" ? tab : undefined;
  };
  const blockTab = () => !!activeTerminal()?.blocks;
  const [home, setHome] = createSignal<string | null>(null);
  const [zen, setZen] = createSignal(false);
  const streamToken = workspaceAvailable ? useStateStreamToken() : undefined;
  createAgentDecisionReadiness(
    () => !!streamToken?.() && !!entities?.value && !!summary?.value && !zen(),
  );
  const [moveRequest, setMoveRequest] = createSignal<string>();
  const [overview, setOverview] = createSignal(false);
  const [palette, setPalette] = createSignal<
    "commands" | "files" | "content" | null
  >(null);
  const [dialog, setDialog] = createSignal<
    | { kind: "editor" }
    | { kind: "agents"; back?: () => void; anchor?: HTMLButtonElement }
    | null
  >(null);
  const agentLaunchDialog = () => {
    const current = dialog();
    return current?.kind === "agents" ? current : null;
  };
  function launchAgents(back?: () => void, anchor?: HTMLButtonElement) {
    setDialog({ kind: "agents", back, anchor });
  }
  const [assistantVisible, setAssistantVisible] = createSignal(false);
  const [deletedCloseResolver, setDeletedCloseResolver] =
    createSignal<((value: boolean) => void) | null>(null);
  const [deletedCloseIds, setDeletedCloseIds] = createSignal<number[]>([]);
  const [pendingTabClose, setPendingTabClose] = createSignal<number | null>(null);
  const pendingTabCloseTab = () =>
    panels().find((t) => t.id === pendingTabClose()) ??
    (space()?.tabs ?? []).find((t) => t.id === pendingTabClose());
  const [mini, setMini] = createSignal(false);
  const [selection, setSelection] =
    createSignal<Extract<Attachment, { kind: "selection" }>>();
  const providers = providerAvailability(
    native || remote,
    () => (native ? prefs?.value : remotePrefs?.value),
    reportError,
    remote,
  );
  const [agentStatus, setAgentStatus] = createSignal<{
    label: string;
    error?: boolean;
  }>();
  // Live-output dev-server URLs (row 188): enriched by the terminal
  // feature, filtered here to the active space, shown by the StatusBar.
  const [devServers, setDevServers] = createSignal<
    ReadonlyMap<string, readonly string[]>
  >(new Map());
  const onDevServer = (event: {
    spaceId: string;
    paneId: string;
    ptyInstance: string;
    url: string;
  }) => {
    setDevServers((prev) => {
      const urls = prev.get(event.spaceId) ?? [];
      if (urls.includes(event.url)) return prev;
      const next = new Map(prev);
      next.set(event.spaceId, [...urls, event.url]);
      return next;
    });
  };
  // Installed shells for the TabBar Terminal submenu (row 73).
  const [shells, setShells] = createSignal<readonly ShellInfo[]>([]);
  if (workspaceAvailable) {
    void commands
      .ptyListShells()
      .then(setShells)
      .catch(() => setShells([]));
  }
  const controlsHost = document.createElement("div");
  controlsHost.className = "flex items-center gap-1";
  const [awaitingProvider, setAwaitingProvider] = createSignal(false);
  createEffect(
    () =>
      awaitingProvider() && providers.ready()
        ? providers.configured()
        : undefined,
    (configured) => {
      if (configured === undefined) return;
      setAwaitingProvider(false);
      if (!configured) {
        setAssistantVisible(true);
        setMini(false);
        setSelection(undefined);
        setAttachment(undefined);
        settings("models");
      }
    },
  );
  function canOpenAssistant() {
    if (providers.configured()) return true;
    if (!providers.ready()) {
      setAwaitingProvider(true);
      return true;
    }
    setAssistantVisible(true);
    settings("models");
    return false;
  }
  const openAssistant = () => {
    if (canOpenAssistant()) setAssistantVisible(true);
  };
  const openConversation = () => setMini(true);
  const toggleMini = () => {
    if (mini()) setMini(false);
    else if (canOpenAssistant()) openConversation();
  };
  function privateTerminal() {
    const tab = active();
    return tab?.kind === "terminal" && tab.private;
  }

  const toggleAssistant = () => {
    if (assistantVisible() && providers.configured())
      setAssistantVisible(false);
    else openAssistant();
  };
  const setInputMode = (mode: InputMode) => {
    if (mode === "ai") openAssistant();
    else setAssistantVisible(false);
  };
  const [visible, setVisible] = createSignal<{
    tab: number;
    leaves: readonly number[];
  }>();
  const [attachment, setAttachment] = createSignal<string>();
  function attachFile(path: string) {
    if (privateTerminal() || !canOpenAssistant()) return;
    setAttachment(path);
    setAssistantVisible(true);
  }
  let explorer: FileExplorerHandle | undefined;
  let pendingSearch = false;
  let explorerSearch: (() => void) | undefined;
  function registerExplorerSearch(focus: () => void) {
    explorerSearch = focus;
    if (pendingSearch) {
      pendingSearch = false;
      focus();
    }
    return () => {
      if (explorerSearch === focus) explorerSearch = undefined;
    };
  }
  let pendingFocus = false;
  let surface!: HTMLDivElement;
  let focusSearch: (() => void) | undefined;
  const sidebar = createSidebar(() => ({
    isFocused: () => explorer?.isFocused() ?? false,
    focus: () => {
      if (explorer) explorer.focus();
      else pendingFocus = true;
    },
  }));
  const lastTerminal = createMemo(() => {
    const view = space();
    if (!view) return null;
    for (const id of view.tabMru) {
      const tab = view.tabs.find((tab) => tab.id === id);
      if (tab?.kind === "terminal" && tab.cwd) return tab.cwd;
    }
    return null;
  });
  const root = createMemo(
    () => cwd() ?? lastTerminal() ?? meta()?.root ?? home(),
  );
  // /app/ sessions may only read inside the space root, so a terminal cwd
  // outside it (e.g. HOME) would open an empty, unauthorized explorer.
  const explorerActiveFile = createMemo(() => {
    const tab = active();
    return tab?.kind === "editor" || tab?.kind === "markdown" ? tab.path : null;
  });
  const hasGitTab = createMemo(
    () => !!space()?.tabs.some((tab) => "repoRoot" in tab && !!tab.repoRoot),
  );
  const repository = repositorySummary({
    native,
    remote,
    spaceId: () => meta()?.id,
    env: environment,
    root,
    cwd,
    tab: active,
    hasGitTab,
    sidebar: () => {
      const view = sidebar.view();
      return view === "explorer" || view === "source-control" ? view : "other";
    },
    collapsed: sidebar.collapsed,
    decorations: () => prefs?.value?.explorerGitDecorations ?? true,
    showBranch: () => !!cwd() && (blockTab() || assistantVisible()),
  });
  const repo = repository.summary;
  // Opened once per space in /app/, even while the panel is hidden (§7.3).
  if (remote) useRemoteScm(() => meta()?.id);
  if (remote)
    createEffect(
      () => meta()?.root ?? cwd() ?? null,
      () => {
        void homeDir().then((value) => {
          if (value) setHome(value.replaceAll("\\", "/"));
        }).catch(() => {});
      },
    );
  createEffect(environment, (env) => {
    let current = true;
    if (remote) return;
    setHome(null);
    if (native && env) {
      const read =
        env.kind === "wsl" ? commands.wslHome(env.distro) : homeDir();
      void read
        .then((path) => {
          if (current) setHome(path.replaceAll("\\", "/"));
        })
        .catch(reportError);
    }
    return () => {
      current = false;
    };
  });
  const act = (command: WorkspaceCommand_Deserialize) => {
    void commands.workspaceCommand(command).catch(reportError);
  };
  const pane = (action: PaneAction_Deserialize) => {
    if (remote) return;
    const tab = active();
    if (tab?.kind === "terminal")
      void commands.workspacePane(tab.id, action).catch(reportError);
  };
  const remoteTabs =
    remote && scopedTabs && remoteContext
      ? props.tabs?.createRemoteTabActions(
          scopedTabs,
          remoteContext,
          () => meta()?.id,
          () => (space()?.tabs ?? []).map((tab) => tab.id),
          reportError,
          () => scopedTabs.snapshot()?.version ?? null,
          () => renderedWorkspaceStamp(),
        )
      : undefined;
  // In /app/ this reaches the scoped workspace_command, which opens editor,
  // Markdown, preview and Git graph tabs inside a granted space.
  function open(tab: OpenTab_Deserialize) {
    const id = meta()?.id;
    if (id) act({ kind: "openTab", spaceId: id, tab, activate: true });
  }
  function openAiDiffTab(input: {
    path: string;
    originalContent: string;
    proposedContent: string;
    approvalId: string;
    isNewFile: boolean;
  }): number | null {
    const spaceId = meta()?.id;
    if (!spaceId) return null;
    void commands
      .workspaceCommand({
        kind: "openTab",
        spaceId,
        tab: {
          kind: "aiDiff",
          path: input.path,
          originalContent: input.originalContent,
          proposedContent: input.proposedContent,
          approvalId: input.approvalId,
          isNewFile: input.isNewFile,
        },
        activate: true,
      })
      .catch(reportError);
    return null;
  }
  function closeAiDiffTab(approvalId: string) {
    const tab = space()?.tabs.find(
      (entry) =>
        entry.kind === "ai-diff" &&
        (entry as { approvalId?: string }).approvalId === approvalId,
    );
    if (tab) requestClose({ kind: "tab", tabId: tab.id });
    else
      void commands
        .workspaceCommand({
          kind: "setAiDiffStatus",
          approvalId,
          status: "approved",
        })
        .catch(reportError);
  }

  createEffect(() => undefined, () => {
    setPreviewNavigator({
      openUrl: (url) => {
        if (!isAllowedPreviewUrl(url)) return false;
        const id = meta()?.id;
        if (!id) return false;
        open({ kind: "preview", url });
        return true;
      },
    });
    onCleanup(() => setPreviewNavigator(null));
  });
  function terminal(blocks = false, privateTab = false) {
    if (remote) {
      remoteTabs?.newTab(
        privateTab ? "private" : blocks ? "blocks" : "terminal",
      );
      return;
    }
    open({ kind: "terminal", cwd: root(), blocks, private: privateTab });
  }
  // A folder picked on an SSH server opens as a new space there.
  setSshFolderHandler(async (host, path) => {
    const env = { kind: "ssh", host } as const;
    const root = await commands.workspaceAuthorize(path, env);
    await commands.workspaceCommand({
      kind: "createSpace",
      name: `${folderName(root)} (${host})`,
      root,
      env,
    });
  });

  function openFolder() {
    if (remote) {
      const id = meta()?.id;
      const start = meta()?.root ?? root();
      if (!id || !start) return;
      void import("@/features/web-remote/folderPickerStore")
        .then((m) => m.pickRemoteFolder(id, start))
        .then(async (picked) => {
          if (!picked) return;
          const space = workspace()?.spaces.find((s) => s.id === id);
          await commands.workspaceCommand({
            kind: "setSpaceRoot",
            spaceId: id,
            root: picked,
          });
          const folderName = pathBasename(picked, IS_WINDOWS) || picked;
          if (space && /^(Space \d+|Default)$/.test(space.name)) {
            await commands.workspaceCommand({
              kind: "renameSpace",
              spaceId: id,
              name: folderName,
            });
          }
          const tab = active();
          if (tab?.kind !== "terminal" || activeTerminalCwd(tab) !== picked) {
            open({ kind: "terminal", cwd: picked, blocks: false, private: false });
          }
        })
        .catch(reportError);
      return;
    }
    void import("@/features/web-remote/nativeAdmin")
      .then((m) => m.workspacePickFolder(root() ?? null))
      .then(async (picked) => {
        if (!picked) return;
        await commands.workspaceAuthorize(picked, null);
        const id = meta()?.id;
        if (id) {
          const space = workspace()?.spaces.find((s) => s.id === id);
          await commands.workspaceCommand({
            kind: "setSpaceRoot",
            spaceId: id,
            root: picked,
          });
          const folderName = pathBasename(picked, IS_WINDOWS) || picked;
          if (space && /^(Space \d+|Default)$/.test(space.name)) {
            await commands.workspaceCommand({
              kind: "renameSpace",
              spaceId: id,
              name: folderName,
            });
          }
        }
        const tab = active();
        if (tab?.kind !== "terminal" || activeTerminalCwd(tab) !== picked) {
          open({ kind: "terminal", cwd: picked, blocks: false, private: false });
        }
      })
      .catch(reportError);
  }

  function openFolderAsSpace() {
    if (remote) {
      const id = meta()?.id;
      const start = meta()?.root ?? root();
      if (!id || !start) return;
      void import("@/features/web-remote/folderPickerStore")
        .then((m) => m.pickRemoteFolder(id, start))
        .then((picked) => {
          if (!picked) return;
          act({
            kind: "createSpace",
            name: pathBasename(picked, IS_WINDOWS) || "Space",
            root: picked,
            env: { kind: "local" },
          });
        })
        .catch(reportError);
      return;
    }
    void import("@/features/web-remote/nativeAdmin")
      .then((m) => m.workspacePickFolder(root() ?? null))
      .then((picked) => {
        if (!picked) return;
        act({
          kind: "createSpace",
          name: pathBasename(picked, IS_WINDOWS) || "Space",
          root: picked,
          env: { kind: "local" },
        });
      })
      .catch(reportError);
  }
  function activateAgent(tabId: number, leafId: number) {
    void commands
      .workspaceCommand({ kind: "focusTab", tabId })
      .then(() => commands.workspacePane(tabId, { kind: "focus", leafId }))
      .catch(reportError);
  }
  const { close } = createWindowLifecycle({
    spaceGone: props.spaceWindowId ? () => !!workspace() && meta()?.view !== windowLabel : undefined,
    disposeLeaves: (ids) => terminalFeature?.dispose(ids),
    activeTab: active,
    root,
    agents: () => entities?.value,
    assistantVisible: () => assistantVisible() || mini(),
    visiblePaneIds: () =>
      visible()?.tab === active()?.id ? visible()?.leaves : undefined,
    activateAgent: (notification) => {
      if (notification.source === "local") openConversation();
      else if (notification.tabId != null)
        activateAgent(notification.tabId, notification.leafId);
    },
  });
  // Remote mode never calls the native close planner: tab closes go through
  // POST /api/tabs; space removal goes through the scoped workspace_command.
  async function requestClose(target: CloseTarget) {
    if (!remote) return void close.request(target);
    if (target.kind === "space") {
      try {
        await commands.workspaceCommand(
          { kind: "removeSpace", spaceId: target.spaceId } as never,
        );
      } catch (error) {
        reportError(error);
      }
      return;
    }
    const tab =
      target.kind === "tab"
        ? target.tabId
        : active()?.kind === "terminal"
          ? active()!.id
          : null;
    if (
      tab != null &&
      (target.kind === "tab" ||
        target.kind === "leaf" ||
        target.kind === "exitedLeaf")
    ) {
      const tabMeta = panels().find((t) => t.id === tab);
      if (
        tabMeta?.kind === "terminal" &&
        remotePrefs?.value?.confirmCloseRunningTerminal === false
      ) {
        try {
          await remoteTabs?.closeTab(tab, true);
        } catch (error) {
          reportError(error);
        }
        return;
      }
      try {
        await remoteTabs?.closeTab(tab);
      } catch (error) {
        const code =
          typeof error === "object" && error !== null
            ? (error as { code?: unknown }).code
            : null;
        if (code === "confirmation_required") {
          setPendingTabClose(tab);
        } else {
          reportError(error);
        }
      }
    }
  }
  const explorerKey = createMemo(() => {
    const id = meta()?.id;
    const path = root();
    return id && path ? `${id}|${environmentKey() ?? ""}|${path}` : null;
  });
  const editorSpaces = createMemo(
    () =>
      new Map(
        (workspace()?.openEditors ?? []).map(
          ({ spaceId, tab }) => [tab.id, spaceId] as const,
        ),
      ),
  );
  const panels = createMemo(() => {
    const tabs = space()?.tabs ?? [];
    const currentIds = new Set(tabs.map((tab) => tab.id));
    return [
      ...tabs,
      ...(workspace()?.openEditors ?? [])
        .filter(({ tab }) => !currentIds.has(tab.id))
        .map(({ tab }) => tab),
    ];
  });
  const openEditor = createEditorOpener({
    spaceId: () => meta()?.id,
    root,
    env: environment,
    active,
    editor: paneRuntime.editor,
  });
  const previews = previewRegistry({
    spaceId: () => meta()?.id,
    workspace: environment,
    root: () => {
      const terminal = space()?.tabs.find(
        (tab) => tab.kind === "terminal" && tab.cwd,
      );
      return cwd() ?? (terminal?.kind === "terminal" ? terminal.cwd : null);
    },
  });
  async function openPaletteFile(
    path: string,
    line?: number,
    column?: number,
    side?: boolean,
  ) {
    if (side) {
      await openFileToSide(path, line);
      return;
    }
    if (line !== undefined) return openEditor(path, line, column);
    const paletteRoot = root();
    const env = environment();
    const tabId = await previews.openFile(path);
    if (tabId != null && paletteRoot && env)
      await commands.paletteRecordRecentFile(paletteRoot, path, env);
  }
  const [remotePathDrop, setRemotePathDrop] = createSignal<
    ReturnType<typeof import("@/web/terminal/remoteFileDrop").createRemoteTerminalFileDrop> | undefined
  >(undefined);
  if (remote) {
    void import("@/web/terminal/remoteFileDrop").then((mod) => {
      setRemotePathDrop(mod.createRemoteTerminalFileDrop());
    });
  }
  const SplitDivider = lazy(() => import("@/app/SplitDivider"), {
    export: "SplitDivider",
  });
  const RemoteBlockPrompt = remote
    ? lazy(() => import("@/features/terminal/BlockPrompt"))
    : undefined;
  const terminalFeature = props.terminals?.({
    space,
    spaceId: () => meta()?.id,
    environment,
    onDevServer,
    close: close.request,
    beginEditorNavigation: paneRuntime.beginEditorNavigation,
    toggleAssistant,
    attach: (text) => {
      if (privateTerminal() || !canOpenAssistant()) return;
      setSelection({ kind: "selection", source: "terminal", text });
      setAssistantVisible(true);
    },
  });
  if (native && terminalFeature) {
    let previous = new Set<number>();
    createEffect(
      () => workspace()?.panes?.map((p) => p.leafId),
      (ids) => {
        const live = new Set(ids);
        const released = [...previous].filter((id) => !live.has(id));
        if (released.length) terminalFeature.dispose(released);
        previous = live;
      },
    );
  }
  const review = async () => {
    const { nativeAiIntegrations } = await loadChatIntegrations();
    return nativeAiIntegrations.reviewedWrites(
      (id) => workspace()?.spaces.find((space) => space.id === id)?.env,
    );
  };
  const editorViews = editorRegistry({
    spaceFor: (tabId) => {
      const id = editorSpaces().get(tabId);
      return id ? workspace()?.spaces.find((space) => space.id === id) : meta();
    },
    open: openEditor,
    close: (tabId) => void close.request({ kind: "tab", tabId }),
    review:
      (props.reviewWrite
        ? async (ticket: { approvalId: string }, approved: boolean) =>
            props.reviewWrite!(ticket.approvalId, approved)
        : undefined) ??
      (async (ticket, approved) => {
        if (typeof ticket === "object" && ticket !== null) {
          const space = workspace()?.spaces.find(
            (s) => s.id === ticket.spaceId,
          );
          const env = space?.env ?? environment() ?? null;
          await commands.agentReviewDecide(
            // Wire `base` is opaque serde Value on the Rust side.
            { ...ticket, base: ticket.base as never },
            approved,
            // The generated wrapper takes the Deserialize env shape.
            (env ?? { kind: "local" }) as never,
          );
          return;
        }
        await (await review()).decide(ticket as never, approved);
      }),
    completeInline: props.completeInline,
    nativeCompletion: native
      ? async (request, signal, workspace) => {
          const { nativeAiIntegrations } = await loadChatIntegrations();
          return nativeAiIntegrations.inlineCompletion(workspace)(
            request,
            signal,
          );
        }
      : undefined,
  });
  const switcher = createTabSwitcher(space, (tabId) =>
    remote && remoteTabs
      ? remoteTabs.focusTab(tabId)
      : act({ kind: "focusTab", tabId }),
  );
  const activeSurface = () =>
    surface.querySelector<HTMLElement>('[data-active-panel="true"]');
  function swap(direction: "left" | "right" | "up" | "down") {
    const panel = activeSurface();
    pane({
      kind: "swap",
      direction,
      bounds: panel ? capturePaneBounds(panel) : null,
    });
  }
  function zoom(delta: number) {
    const current = prefs?.value?.zoomLevel ?? 1;
    const next =
      delta === 0
        ? 1
        : Math.max(0.5, Math.min(2, Math.round((current + delta) * 100) / 100));
    if (current !== next)
      void commands
        .settingsUpdate({ zoomLevel: next }, null)
        .catch(reportError);
  }
  createEffect(
    () => prefs?.value?.zoomLevel ?? 1,
    (value) => {
      document.documentElement.style.setProperty("--app-zoom", String(value));
      return () => document.documentElement.style.removeProperty("--app-zoom");
    },
  );
  // /app/ shows Settings over the page, addressed by `#settings/<tab>` as
  // the React build did, so Back closes it.
  const settingsHash = () => {
    const hash = location.hash;
    if (!hash.startsWith("#settings")) return null;
    return hash.slice("#settings".length).replace(/^\//, "") || "general";
  };
  const [remoteSettings, setRemoteSettings] = createSignal<string | null>(
    remote ? settingsHash() : null,
  );
  if (remote) {
    const onHash = () => setRemoteSettings(settingsHash());
    window.addEventListener("hashchange", onHash);
    onCleanup(() => window.removeEventListener("hashchange", onHash));
  }
  const settings = (section: string | null = null) => {
    if (remote) {
      location.hash = section ? `#settings/${section}` : "#settings";
      return;
    }
    void commands.openSettingsWindow(section).catch(reportError);
  };
  function askFromSelection() {
    if (privateTerminal() || !canOpenAssistant()) return;
    const text = activeSelection();
    if (!text?.trim()) return;
    setSelection({
      kind: "selection",
      source: active()?.kind === "terminal" ? "terminal" : "editor",
      text,
    });
    setAssistantVisible(true);
  }
  const { askPopup, setAskPopup, onAskFromSelection } = useSelectionAskAi({
    captureActiveSelection: activeSelection,
    askFromSelection,
  });
  const askPresence = usePresence(() => Boolean(askPopup()), 120);
  const miniPresence = usePresence(() => mini(), 200);
  function cycleSpace(delta: number) {
    if (props.spaceWindowId) return;
    if (!remote) return act({ kind: "cycleSpace", step: delta > 0 ? "next" : "previous" });
    const hosted = workspace()?.spaces.filter((s) => s.view === windowLabel) ?? [];
    if (hosted.length < 2) return;
    const index = hosted.findIndex((s) => s.id === meta()?.id);
    remoteTabs?.switchSpace(hosted[(index + delta + hosted.length) % hosted.length].id);
  }
  const shellHandlers: ShortcutHandlers = {
    "tab.new": () => terminal(),
    "tab.newBlock": () => terminal(true),
    "tab.newPrivate": () => terminal(false, true),
    "tab.newPreview": () => open({ kind: "preview", url: "" }),
    "tab.newEditor": () => setDialog({ kind: "editor" }),
    "tab.close": () => {
      const tab = active();
      if (tab)
        requestClose(
          tab.kind === "terminal" && tab.tree.kind === "split"
            ? { kind: "leaf", leafId: tab.activeLeafId }
            : { kind: "tab", tabId: tab.id },
        );
    },
    "tab.next": () => switcher.step(1),
    "tab.prev": () => switcher.step(-1),
    "tab.selectByIndex": (event) => {
      const id = meta()?.id,
        digit = tabDigit(event, event.shiftKey);
      if (id && digit)
        act({ kind: "focusTabByIndex", spaceId: id, index: digit - 1 });
    },
    "space.overview": () => setOverview(true),
    "space.next": () => cycleSpace(1),
    "space.prev": () => cycleSpace(-1),
    "pane.splitRight": () => pane({ kind: "split", direction: "row" }),
    "pane.splitDown": () => pane({ kind: "split", direction: "col" }),
    "pane.focusNext": () => pane({ kind: "cycle", forward: true }),
    "pane.focusPrev": () => pane({ kind: "cycle", forward: false }),
    "pane.swapLeft": () => swap("left"),
    "pane.swapRight": () => swap("right"),
    "pane.swapUp": () => swap("up"),
    "pane.swapDown": () => swap("down"),
    "sidebar.toggle": sidebar.toggle,
    "pane.source": () => sidebar.cycleView("source-control"),
    "explorer.focus": sidebar.toggleExplorerFocus,
    "explorer.search": () => {
      sidebar.openView("explorer");
      const focus = explorerSearch ?? explorer?.focusSearch;
      if (!focus) pendingSearch = true;
      else
        requestAnimationFrame(() => {
          if (sidebar.view() === "explorer" && !sidebar.collapsed()) focus();
        });
    },
    "explorer.toggleHidden": () => {
      sidebar.openView("explorer");
      void commands
        .settingsUpdate({ showHidden: !prefs?.value?.showHidden }, null)
        .catch(reportError);
    },
    "settings.open": () => settings(),
    "search.focus": () => {
      const editor = paneRuntime.editor();
      if (editor?.openSearch) editor.openSearch();
      else focusSearch?.();
    },
    "view.zoomIn": () => zoom(0.1),
    "view.zoomOut": () => zoom(-0.1),
    "view.zoomReset": () => zoom(0),
    "view.zenMode": () => setZen((v) => !v),
    "commandPalette.open": () => setPalette("commands"),
    "commandPalette.files": () => setPalette("files"),
    "commandPalette.content": () => setPalette("content"),
    "ai.toggle": toggleAssistant,
    "ai.toggleMini": toggleMini,
    "ai.askSelection": onAskFromSelection,
    "agent.focusAttention": () => {
      const id = summary?.value?.nextWaiting;
      const agent = id != null ? entities?.value?.[id] : undefined;
      if (agent?.tabId != null && agent.leafId != null)
        activateAgent(agent.tabId, agent.leafId);
    },
  };
  const runtimeHandlers = createMemo<ShortcutHandlers>(() => {
    const terminal = paneRuntime.terminal();
    const editor = paneRuntime.editor();
    return {
      "terminal.clear": terminal?.clear && (() => terminal.clear?.()),
      "terminal.scrollToBottom":
        terminal?.scrollToBottom && (() => terminal.scrollToBottom?.()),
      "terminal.historyPrev":
        terminal?.writeShellKey &&
        (() =>
          terminal.writeShellKey?.(SHELL_KEYS["terminal.historyPrev"].data)),
      "terminal.historyNext":
        terminal?.writeShellKey &&
        (() =>
          terminal.writeShellKey?.(SHELL_KEYS["terminal.historyNext"].data)),
      "terminal.toggleInput":
        terminal?.toggleInput ?? (blockTab() ? toggleAssistant : undefined),
      "blocks.prev":
        terminal?.navigateBlocks && (() => terminal.navigateBlocks?.(-1)),
      "blocks.next":
        terminal?.navigateBlocks && (() => terminal.navigateBlocks?.(1)),
      "editor.undo": editor?.undo && (() => editor.undo?.()),
      "editor.redo": editor?.redo && (() => editor.redo?.()),
      "editor.save":
        editor?.save &&
        (() => {
          void runPaneAction(() => editor.save?.());
        }),
      "editor.aiComplete": editor?.aiComplete && (() => editor.aiComplete?.()),
      "editor.codeComplete":
        editor?.codeComplete && (() => editor.codeComplete?.()),
    };
  });
  const handlers = createMemo(() => ({
    ...shellHandlers,
    ...runtimeHandlers(),
  }));
  function activeSelection() {
    return (
      paneRuntime.terminal()?.selection?.() ??
      paneRuntime.editor()?.selection?.()
    );
  }
  const hasSelection = () => !!activeSelection()?.trim();
  const overrides = () => prefs?.value?.shortcuts;
  const shortcut = (id: keyof ShortcutHandlers) =>
    shortcutLabel(id, overrides());
  installShortcuts({
    handlers,
    user: overrides,
    isDisabled: (id, e) =>
      !!close.pending() ||
      (Object.hasOwn(runtimeHandlers(), id) && !runtimeHandlers()[id]) ||
      shellShortcutDisabled(id, e, { activeTab: active(), hasSelection }),
  });
  async function openGitHistory(path = repository.graphPath() ?? root()) {
    const spaceId = meta()?.id,
      env = environment();
    if (!spaceId || !path) return;
    const info = await commands.gitResolveRepo(path, env ?? null);
    if (spaceId !== meta()?.id || env !== environment()) return;
    if (!info) throw new Error("No Git repository at this path.");
    open({ kind: "gitHistory", repoRoot: info.repoRoot, branch: info.branch });
  }
  function openFile(path: string, pin = false) {
    void previews.openFile(path, pin).catch(reportError);
  }
  const isMarkdownPath = (p: string) => /\.(md|markdown|mdx)$/i.test(p);
  async function openFileToSide(path: string, line?: number) {
    const existed = (space()?.tabs ?? []).some(
      (t) => t.kind === "editor" && t.path === path,
    );
    const id = await previews.openFile(path, true, undefined, {
      activate: false,
    });
    if (id == null) return;
    const current = space()?.activeTabId ?? 0;
    if (id === current) splitTabRight(id);
    else setSecondaryTabId(id);
    if (!existed && isMarkdownPath(path)) {
      void commands
        .workspaceCommand({ kind: "setMarkdownView", tabId: id, rendered: true })
        .catch(reportError);
    }
    if (line !== undefined) {
      if (id === current) paneRuntime.focusTab(id);
      paneRuntime.navigateEditor(id, line, false);
    }
  }
  function openTerminal(path: string) {
    open({ kind: "terminal", cwd: path, blocks: false, private: false });
  }
  async function pinRepository(path: string | null) {
    if (await repository.setTarget(path)) sidebar.openView("source-control");
  }
  async function canReplace(path: string, env: WorkspaceEnv | null) {
    const plans = await Promise.all(
      [false, true].map((dirty) =>
        commands.workspaceClosePlan({
          kind: "deletedPaths",
          env: env ?? { kind: "local" },
          paths: [path],
          dirty,
        }),
      ),
    );
    return plans.every((plan) => plan.closeTabIds.length === 0);
  }
  async function closeDeleted(paths: string[], env: WorkspaceEnv | null) {
    if (remote) {
      const isDeleted = (path: string) =>
        paths.some(
          (deleted) =>
            path === deleted || path.startsWith(`${deleted}/`),
        );
      const affected = (space()?.tabs ?? []).filter(
        (tab) =>
          (tab.kind === "editor" || tab.kind === "markdown") &&
          isDeleted(tab.path),
      );
      const dirty = affected.filter(
        (tab) => tab.kind === "editor" && tab.dirty,
      );
      const clean = affected.filter(
        (tab) => !(tab.kind === "editor" && tab.dirty),
      );
      for (const tab of clean) void remoteTabs?.closeTab(tab.id).catch(reportError);
      if (dirty.length > 0) {
        const ok = await new Promise<boolean>((resolve) => {
          setDeletedCloseIds(dirty.map((tab) => tab.id));
          setDeletedCloseResolver(() => resolve);
        });
        if (ok)
          for (const tab of dirty)
            void remoteTabs?.closeTab(tab.id, true).catch(reportError);
      }
      return;
    }
    const target = {
      kind: "deletedPaths",
      env: env ?? { kind: "local" },
      paths,
    } as const;
    await close.request({ ...target, dirty: false });
    await close.request({ ...target, dirty: true });
  }
  function DiffView(p: PaneContentData<"git-diff" | "git-commit-file">) {
    return (
      <Show when={p.visible}>
        <Loading>
          <GitDiffPane
            tab={p.tab}
            env={environment() ?? null}
            editorFontSize={prefs?.value?.editorFontSize}
            editorTheme={prefs?.value?.editorTheme ?? "auto"}
          />
        </Loading>
      </Show>
    );
  }
  const RemoteTerminalSurface = (pane: PaneContentData<"terminal">) => (
    <RemoteTerminalView
      tabId={pane.tab.id}
      leafId={pane.leaf.id}
      focused={pane.focused && pane.tab.id === active()?.id}
      visible={pane.visible}
      spaceId={() => meta()?.id ?? null}
      scopedTabs={scopedTabs}
      context={remoteContext}
      grant={remoteGrant}
      typingBar={remoteGrant.input && narrow()}
      onPending={(tabId) => {
        if (pane.focused) remoteTabs?.focusTab(tabId);
      }}
      cursorStyle={remotePrefs?.value?.terminalCursorStyle}
      cursorBlink={remotePrefs?.value?.terminalCursorBlink}
    />
  );
  const views: PaneContentRegistry = {
    explorer: (p) => (
      <AfterFirstShow visible={p.visible && workspaceAvailable}>
        <Loading>
          <Show
            when={explorerKey()}
            keyed
            fallback={
              <div class="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
                <div class="text-xs text-muted-foreground">
                  No folder for this space
                </div>
              </div>
            }
          >
            {(_key) => {
              const tree = () => (
                <FileExplorer
                  visible={p.visible}
                  rootPath={remote ? (meta()?.root ?? null) : (root() ?? null)}
                  spaceId={meta()?.id ?? null}
                  workspace={environment()}
                  preferences={
                    remote
                      ? {
                          showHidden: remotePrefs?.value?.showHidden ?? false,
                          gitDecorations:
                            remotePrefs?.value?.explorerGitDecorations ?? true,
                        }
                      : {
                          showHidden: prefs?.value?.showHidden ?? false,
                          gitDecorations:
                            prefs?.value?.explorerGitDecorations ?? true,
                        }
                  }
                  activeFilePath={explorerActiveFile()}
                  onOpenFile={(path) => {
                    openFile(path);
                    setDrawer(false);
                  }}
                  onOpenFileToSide={(path) => {
                    void openFileToSide(path).catch(reportError);
                    setDrawer(false);
                  }}
                  onPickFolder={
                    !remote
                      ? openFolder
                      : () => {
                          setDrawer(false);
                          openFolder();
                        }
                  }
                  onRevealInTerminal={openTerminal}
                  onOpenInSourceControl={
                    (path) => void pinRepository(path).catch(reportError)
                  }
                  onOpenGitHistory={(path) =>
                    void openGitHistory(path).catch(reportError)
                  }
                  onServeLive={serveWithLiveServer}
                  onPathRenamed={(from, to, env) =>
                    act({
                      kind: "retargetPath",
                      from,
                      to,
                      env: env ?? { kind: "local" },
                    })
                  }
                  onPathsDeleted={closeDeleted}
                  canReplacePath={canReplace}
                  pathDropTarget={p.pathDrop}
                  onAttachToAgent={attachFile}
                  transfer={transferBridge}
                  register={(handle) => {
                    explorer = handle;
                    if (handle && pendingFocus) {
                      pendingFocus = false;
                      handle.focus();
                    }
                    if (handle && pendingSearch) {
                      pendingSearch = false;
                      handle.focusSearch();
                    }
                  }}
                  onError={reportError}
                />
              );
              return (
                <Show when={sshHost()} keyed fallback={tree()}>
                  {(host) => (
                    <RemoteGate
                      host={host}
                      root={(remote ? meta()?.root : root()) ?? null}
                    >
                      {tree()}
                    </RemoteGate>
                  )}
                </Show>
              );
            }}
          </Show>
        </Loading>
      </AfterFirstShow>
    ),
    "source-control": (p) => (
      <AfterFirstShow visible={p.visible}>
        <Loading>
          <SourceControlPanel
            visible={p.visible}
            topics={repository.topics()}
            workspace={environment() ?? null}
            openError={repository.error()}
            onRetry={repository.retry}
            fixed={repository.fixed()}
            onPinRepository={(path) =>
              void pinRepository(path).catch(reportError)
            }
            onFollowRepositoryContext={() =>
              void pinRepository(null).catch(reportError)
            }
            onNavigateToPath={openTerminal}
            onOpenFile={openFile}
            onOpenDiff={open}
            onOpenHistory={() => openGitHistory().catch(reportError)}
            generateCommitMessage={async (repoRoot, workspace) => {
              const { nativeAiIntegrations } = await loadChatIntegrations();
              return nativeAiIntegrations.generateCommitMessage(
                repoRoot,
                workspace ?? undefined,
              );
            }}
          />
        </Loading>
      </AfterFirstShow>
    ),
    "git-history": (p) => (
      <Show when={p.visible}>
        <Loading>
          <GitHistoryPane
            repoRoot={p.tab.repoRoot}
            workspace={environment() ?? null}
            active={p.visible}
            onOpenFile={open}
            registerCapabilities={p.registerCapabilities}
            onFocusSearch={() => focusSearch?.()}
          />
        </Loading>
      </Show>
    ),
  };
  const registry: PaneContentRegistry = {
    ...views,
    ...previews.registry,
    ...editorViews,
    "git-diff": DiffView,
    "git-commit-file": DiffView,
    get terminal() {
      if (remote) return RemoteTerminalSurface;
      return prefs?.value && environment()
        ? terminalFeature?.Terminal
        : undefined;
    },
    chat: (pane) => (
      <Loading>
        <ChatSurface
          visible={pane.visible}
          mini={mini()}
          expand={openAssistant}
          onOpenConversation={() => setMini(true)}
          settings={(native ? prefs?.value : remotePrefs?.value)}
          cwd={privateTerminal() ? null : cwd()}
          workspaceRoot={meta()?.root}
          activeFile={filePath(active())}
          terminalPrivate={privateTerminal()}
          workspace={environment()}
          selection={selection()}
          onSelectionConsumed={() => setSelection(undefined)}
          onRunInTerminal={
            !privateTerminal()
              ? paneRuntime.terminal()?.insertCommand
              : undefined
          }
          controlsHost={assistantVisible() && !zen() ? controlsHost : undefined}
          providerAvailable={providers.available}
          onApprovalPending={openConversation}
          onAgentStatus={setAgentStatus}
          attachmentPath={pane.attachment}
          onAttachmentConsumed={pane.consumeAttachment}
          onReviewEdit={async (sessionId, edit) => {
            const id = meta()?.id;
            if (!id) throw new Error("The review workspace is unavailable");
            await (await review()).open(id, sessionId, edit);
            setMini(false);
          }}
          onClose={() => setMini(false)}
          onOpenSettings={(section = "models") => settings(section)}
        />
      </Loading>
    ),
    ...props.registry,
  };
  const renderSidebarView = (view: SidebarView) => view === "diagrams" ? (
    <Loading>
      <Show when={meta()?.id} keyed>
        {(_spaceId) => (
          <DiagramPanel
            root={meta()?.root ?? ""}
            workspace={environment() ?? null}
            onOpen={(path) => {
              setDrawer(false);
              openFile(path, true);
            }}
          />
        )}
      </Show>
    </Loading>
  ) : view === "agents" ? (
    <Loading>
      <WorkspaceAgents
        spaceId={meta()?.id ?? ""}
        name={meta()?.name ?? ""}
        tabs={space()?.tabs ?? []}
        entities={entities?.value}
        remoteTabs={scopedTabs?.snapshot()?.tabs}
        open={(id, leaf) => {
          setDrawer(false);
          if (remote) remoteTabs?.focusTab(id);
          else if (leaf != null) activateAgent(id, leaf);
        }}
      />
    </Loading>
  ) : (
    <div tabindex={-1} class="h-full min-h-0 terax-panel-in">
      <Show
        when={view === "explorer" || view === "source-control"}
        fallback={
          <Loading>
            <Show
              when={view === "desktop" && remote}
              fallback={
                <ProblemsPanel
                  onOpenAt={(path, line) => {
                    setDrawer(false);
                    void openPaletteFile(path, line).catch(reportError);
                  }}
                />
              }
            >
              <DesktopTabsPanel
                activeSpaceId={meta()?.id ?? "default"}
                myLabel={windowLabel}
                localTerminalTabs={(space()?.tabs ?? [])
                  .filter((tab) => tab.kind === "terminal")
                  .map((tab) => ({ id: tab.id, title: tab.title, spaceId: meta()?.id }))}
                tabsSnapshot={scopedTabs ?? undefined}
              />
            </Show>
          </Loading>
        }
      >
        <PaneContent
          content={
            view === "explorer"
              ? {
                  kind: view,
                  visible: drawer() || (!drawerMode() && !sidebar.collapsed()),
                  pathDrop: remote
                    ? remotePathDrop()
                    : terminalFeature?.pathDrop,
                  registerSearch: registerExplorerSearch,
                }
              : {
                  kind: "source-control",
                  visible: drawer() || (!drawerMode() && !sidebar.collapsed()),
                }
          }
          registry={registry}
        />
      </Show>
    </div>
  );
  const paneChildren = () => (
    <div class="h-full min-h-0">
      <div class="terax-pane flex h-full min-h-0 flex-col">
        <div
          ref={surface}
          data-terminal-stack=""
          class="relative min-h-0 flex-1"
          style={{ "--terax-split": `${splitRatio() * 100}%` }}
        >
          <div
            data-terminal-area=""
            aria-hidden="true"
            class={[
              "zoom-exempt pointer-events-none absolute inset-0 overflow-hidden",
              !activeTerminal() && "opacity-0",
            ]}
          />
          <For each={panels()} keyed={(tab) => tab.id}>
            {(tab) => (
              <Show
                when={
                  !tab().cold ||
                  tab().id === space()?.activeTabId ||
                  tab().id === secondaryTabId()
                }
              >
                <div
                  data-active-panel={String(tab().id === space()?.activeTabId)}
                  hidden={
                    tab().id !== space()?.activeTabId &&
                    tab().id !== secondaryTabId()
                  }
                  style={slotStyle(
                    slotOf(
                      tab().id,
                      space()?.activeTabId ?? 0,
                      secondaryTabId(),
                    ),
                    secondaryTabId() != null,
                  )}
                  class={[
                    "absolute inset-0",
                    tab().kind === "terminal" && "px-3 pt-2 pb-2",
                  ]}
                >
                  <PaneTree
                    tab={tab()}
                    visible={
                      tab().id === space()?.activeTabId ||
                      tab().id === secondaryTabId()
                    }
                    registry={registry}
                    runtime={paneRuntime}
                    onError={reportError}
                    onVisibleLeavesChanged={(id, leaves) => {
                      if (id === space()?.activeTabId)
                        setVisible({ tab: id, leaves });
                    }}
                  />
                </div>
              </Show>
            )}
          </For>
          <Show when={secondaryTabId() != null}>
            <SplitDivider
              ratio={splitRatio()}
              surface={surface}
              onCommit={(next) => {
                surface.style.setProperty("--terax-split", `${next * 100}%`);
                setSplitRatio(next);
              }}
              onReset={() => {
                surface.style.setProperty("--terax-split", "50%");
                setSplitRatio(0.5);
              }}
            />
          </Show>
        </div>
        <WorkspaceInputBar
          native={native}
          block={blockTab()}
          terminal={active()?.kind === "terminal"}
          cwd={cwd()}
          home={home()}
          branch={repo()?.branch}
          prompt={
            remote ? RemoteBlockPrompt : terminalFeature?.Prompt
          }
          leafId={activeTerminal()?.activeLeafId}
          shortcut={shortcut("terminal.toggleInput")}
          attachment={attachment()}
          consumeAttachment={() => setAttachment(undefined)}
          conversationVisible={mini()}
          assistantVisible={assistantVisible()}
          providerConfigured={providers.configured()}
          providersLoading={!providers.ready()}
          onConnect={() => settings("models")}
          onMode={setInputMode}
          registry={registry}
        />
      </div>
    </div>
  );
  createEffect(
    () => meta()?.id,
    () => {
      setDrawer(false);
    },
  );
  const shell = () => (
    <div class="relative flex h-screen flex-col overflow-hidden bg-frame text-foreground">
      <Show when={!zen()}>
        <Header
          onToggleSidebar={() =>
            drawerMode() ? setDrawer((open) => !open) : sidebar.toggle()
          }
          onOpenCommandPalette={() => setPalette("commands")}
          onOpenSettings={() => settings()}
          onActivateAgent={activateAgent}
          onActivateLocalAgent={openConversation}
          webDecisions={remote ? decisions?.value ?? [] : undefined}
          agents={summary?.value}
          agentEntities={Object.values(entities?.value ?? {})}
          searchTarget={paneRuntime.search()}
          searchShortcut={shortcut("search.focus").split(" ").join(KEY_SEP)}
          registerSearchFocus={(fn) => {
            focusSearch = fn;
          }}
          spaceSwitcher={
            <SpaceSwitcher
              open={overview()}
              moveRequest={moveRequest()}
              clearMoveRequest={() => setMoveRequest(undefined)}
              onOpenChange={setOverview}
              spaces={workspace()?.spaces ?? []}
              windowLabel={windowLabel}
              activeId={meta()?.id ?? null}
              activeView={space()}
              root={root()}
              agents={entities?.value}
              shortcut={shortcut("space.overview")}
              onClose={requestClose}
            />
          }
          renderTabs={(compact) => (
            <TabBar
              tabs={space()?.tabs ?? []}
              activeId={space()?.activeTabId ?? null}
              splitTabId={secondaryTabId()}
              onSplitRight={(tabId) => splitTabRight(tabId)}
              onCloseSplit={() => closeSplit()}
              onSelectTab={(id) => {
                if (id !== secondaryTabId()) {
                  if (remote) remoteTabs?.focusTab(id);
                  else void commands.workspaceCommand({ kind: "focusTab", tabId: id } as never);
                  return;
                }
                paneRuntime.focusTab(id);
              }}
              spaceId={meta()?.id ?? null}
              spaces={workspace()?.spaces ?? []}
              agents={entities?.value}
              compact={compact()}
              onClose={requestClose}
              onNewTab={(mode) => remoteTabs?.newTab(mode)}
              onFocusTab={(tabId) => {
                remoteTabs?.focusTab(tabId);
                setDrawer(false);
              }}
              terminalCwd={root()}
              shortcut={(id) => shortcut(id).split(" ").join(KEY_SEP)}
              onNewEditor={() => setDialog({ kind: "editor" })}
              onLaunchAgents={launchAgents}
              onOpenNewTabMenu={() => {
                if (agentLaunchDialog()?.anchor) setDialog(null);
              }}
              onNewGitGraph={() => void openGitHistory().catch(reportError)}
              shells={shells()}
              terminalShell={native ? prefs?.value?.terminalShell : remotePrefs?.value?.terminalShell}
              spaceEnv={meta()?.env}
              onPickShell={
                remote
                  ? (shell) => remoteTabs?.newTab("terminal", shell)
                  : (shell) =>
                      open({
                        kind: "terminal",
                        cwd: root(),
                        blocks: false,
                        private: false,
                        shell,
                      })
              }
            />
          )}
        />
      </Show>
      <main class="zoom-content relative flex min-h-0 flex-1 flex-col">
        <Show
          when={!drawerMode()}
          fallback={
            <>
              {paneChildren()}
              <Loading>
                <RemoteDrawer
                  open={drawer()}
                  onClose={() => setDrawer(false)}
                  view={sidebar.view()}
                  onView={(view) => {
                    sidebar.openView(view);
                  }}
                  changedCount={repo()?.changedCount}
                  problemCount={problemCount(diagnosticsByPath())}
                >
                  {renderSidebarView(sidebar.view())}
                </RemoteDrawer>
              </Loading>
            </>
          }
        >
          <Sidebar
            controller={sidebar}
            changedCount={repo()?.changedCount}
            problemCount={problemCount(diagnosticsByPath())}
            desktop={remote}
            renderView={renderSidebarView}
          >
            {paneChildren()}
          </Sidebar>
        </Show>
        <Show when={workerSpace()}>
          {(context) => (
            <Show when={workerPanelSpace() === context().key}>
              <div class="absolute inset-y-0 right-0 z-20 max-w-full">
                <Loading>
                  <WorkerPanel
                    {...context()}
                    close={() => setWorkerPanelSpace(undefined)}
                    focus={(tabId) => remote && remoteTabs
                      ? remoteTabs.focusTab(tabId)
                      : act({ kind: "focusTab", tabId })}
                    send={({spaceId, bootId, activationEpoch, ...action}) =>
                      invoke("orchestration_workers", {
                        request: { spaceId, bootId, activationEpoch, action },
                      })
                    }
                  />
                </Loading>
              </div>
            </Show>
          )}
        </Show>
      </main>
      <Show when={!zen()}>
        <StatusBar
          compact={drawerMode()}
          spaceName={meta()?.name}
          cwd={cwd()}
          explorerFolder={remote ? (meta()?.root ?? null) : (root() ?? null)}
          filePath={filePath(active())}
          diagnostics={paneRuntime.editor()?.diagnostics?.()}
          onOpenProblems={() => sidebar.openView("problems")}
          onOpenSourceControl={() => sidebar.openView("source-control")}
          lspStatus={
            <Show when={active()?.kind === "editor"}>
              <Loading>
                <LspStatusPill filePath={filePath(active())} />
              </Loading>
            </Show>
          }
          home={home()}
          environment={meta()?.env}
          onWorkspaceChange={(env) => {
            const id = meta()?.id;
            if (id)
              void commands
                .workspaceSwitchEnvironment(id, env)
                .then((ids) => {
                  terminalFeature?.dispose(ids);
                  return env.kind === "wsl"
                    ? commands.settingsUpdate(
                        { lastWslDistro: env.distro },
                        null,
                      )
                    : null;
                })
                .catch(reportError);
          }}
          onCd={(path) => {
            const terminal = paneRuntime.terminal();
            if (terminal?.cd) void runPaneAction(() => terminal.cd?.(path));
          }}
          privateActive={
            active()?.kind === "terminal" &&
            (active() as Extract<Tab_Serialize, { kind: "terminal" }>).private
          }
          spaceId={meta()?.id}
          sshItems={
            <Loading>
              <SshStatusItems />
            </Loading>
          }
          showResources={dyPrefs().statusBarResourceUsage}
          showHidden={prefs?.value?.showHidden}
          remoteAccess={
            native ? (
              <Loading>
                <RemoteAccessPill
                  bridge={remoteAccessBridge}
                  spaces={workspace()?.spaces}
                />
              </Loading>
            ) : remote ? (
              <Loading>
                <RemoteStatusControls />
              </Loading>
            ) : undefined
          }
          workerControls={
            <Show when={workerSpace()}>
              {(context) => (
                <button type="button"
                  class="h-6 border border-koma-border px-2 text-xs text-koma-fg hover:bg-koma-hover"
                  aria-expanded={workerPanelSpace() === context().key ? "true" : "false"}
                  onClick={() => setWorkerPanelSpace((id) => id === context().key ? undefined : context().key)}
                >Workers</button>
              )}
            </Show>
          }
          agentControls={
            <Show when={agentStatus()}>
              {(status) => (
                <button
                  type="button"
                  title="Open AI log"
                  onClick={openConversation}
                  class={[
                    "flex h-6 items-center gap-1.5 rounded-md border px-1.5 text-[11px]",
                    status().error
                      ? "border-destructive/40 text-destructive"
                      : "border-border/60 text-muted-foreground",
                  ]}
                >
                  <Icon
                    icon={status().error ? AlertCircleIcon : Loading03Icon}
                    size={12}
                    class={status().error ? "" : "animate-spin"}
                  />
                  <span class="max-w-[180px] truncate">{status().label}</span>
                </button>
              )}
            </Show>
          }
          composerControls={
            assistantVisible() && providers.configured() ? (
              <div class="flex items-center gap-1">
                {controlsHost}
                <AiStatusBarControls
                  onClosePanel={() => setAssistantVisible(false)}
                  onToggleMini={toggleMini}
                  miniOpen={mini()}
                  toggleHint={shortcut("ai.toggle")}
                />
                <Button
                  size="icon-xs"
                  variant="ghost"
                  title={
                    mini() ? "Close AI chat window" : "Open AI chat window"
                  }
                  aria-label={
                    mini() ? "Close AI chat window" : "Open AI chat window"
                  }
                  onClick={toggleMini}
                >
                  <Icon icon={Message01Icon} size={13} />
                </Button>
              </div>
            ) : undefined
          }
          scmSummary={
            !dyPrefs().statusBarGitBranch
              ? null
              : remote
                ? remoteScmSummarySignal()
                : (repo() ?? null)
          }
          gitReadOnly={false}
          devServers={meta()?.id ? (devServers().get(meta()!.id) ?? []) : []}
          onOpenDevUrl={(url) => open({ kind: "preview", url })}
          onError={reportError}
          onOpenAi={openAssistant}
          aiShortcut={shortcut("ai.toggle").split(" ").join(KEY_SEP)}
        />
      </Show>
      {native && (
        <Loading>
          <UpdaterNotice />
        </Loading>
      )}
      <Loading>
        <SshDialogs />
      </Loading>
      <Show when={remoteSettings()} keyed>
        {(tab) => (
          <div class="fixed inset-0 z-50 bg-background">
            <Loading>
              <RemoteSettings
                initialTab={tab}
                onClose={() => {
                  location.hash = "";
                }}
              />
            </Loading>
          </div>
        )}
      </Show>
      <Show when={isRemoteRuntime()}>
        <Loading>
          <BrowserFolderPicker />
        </Loading>
      </Show>
      <AgentRunBridge
        openAiDiffTab={openAiDiffTab}
        closeAiDiffTab={closeAiDiffTab}
      />
      <LocalAgentNotificationsBridge onActivate={openConversation} />
      <Show when={!remote}>
        <Loading>
          <HostBridge />
        </Loading>
      </Show>
      <Show when={askPresence.mounted()}>
        <SelectionAskAi
          state={askPresence.state()}
          x={askPopup()?.x ?? 0}
          y={askPopup()?.y ?? 0}
          onAsk={onAskFromSelection}
          onDismiss={() => setAskPopup(null)}
          shortcut={shortcut("ai.askSelection")}
        />
      </Show>
      <Show when={miniPresence.mounted()}>
        <AiMiniWindow state={miniPresence.state()}>
          <ChatSurface
            visible={true}
            mini={mini()}
            expand={openAssistant}
            onOpenConversation={() => setMini(true)}
            settings={(native ? prefs?.value : remotePrefs?.value)}
            cwd={privateTerminal() ? null : cwd()}
            workspaceRoot={meta()?.root}
            activeFile={filePath(active())}
            terminalPrivate={privateTerminal()}
            workspace={environment()}
            selection={selection()}
            onSelectionConsumed={() => setSelection(undefined)}
            onRunInTerminal={
              !privateTerminal()
                ? paneRuntime.terminal()?.insertCommand
                : undefined
            }
            controlsHost={assistantVisible() && !zen() ? controlsHost : undefined}
            providerAvailable={providers.available}
            onApprovalPending={openConversation}
            onAgentStatus={setAgentStatus}
            attachmentPath={undefined}
            onAttachmentConsumed={() => {}}
            onReviewEdit={async (sessionId, edit) => {
              const id = meta()?.id;
              if (!id) throw new Error("The review workspace is unavailable");
              await (await review()).open(id, sessionId, edit);
              setMini(false);
            }}
            onClose={() => setMini(false)}
            onOpenSettings={(section = "models") => settings(section)}
          />
        </AiMiniWindow>
      </Show>
      <Show when={switcher.state()}>
        <Loading>
          <TabSwitcherHud view={space()} controller={switcher} />
        </Loading>
      </Show>
      <Show when={remote && transferState()}>
        {(t) => (
          <TransferToast
            name={t().name}
            done={t().done}
            total={t().total}
            startedAt={t().startedAt}
            now={transferNow()}
            status={t().status}
            message={t().message}
            onCancel={() => transferAbort?.abort()}
            onDismiss={() => setTransferState(null)}
          />
        )}
      </Show>
      <Show when={workspaceAvailable ? palette() : null}>
        {(mode) => (
          <Loading>
            <WorkspacePalette
              initialMode={mode()}
              handlers={handlers()}
              shortcut={shortcut}
              openShortcuts={() => settings("shortcuts")}
              openGit={() => void openGitHistory().catch(reportError)}
              connectSsh={openSshPicker}
              openFolder={openFolder}
              openFolderAsSpace={openFolderAsSpace}
              newSpace={() => {
                const env = environment();
                if (!env) return;
                const root = cwd() ?? home() ?? meta()?.root ?? null;
                if (remote) {
                  void commands
                    .workspaceCommand({
                      kind: "createSpace",
                      name: `Space ${(workspace()?.spaces.length ?? 0) + 1}`,
                      root,
                      env,
                    })
                    .catch(reportError);
                  return;
                }
                act({
                  kind: "createSpace",
                  name: `Space ${(workspace()?.spaces.length ?? 0) + 1}`,
                  root,
                  env,
                });
              }}
              switchSpace={(spaceId) => {
                const target = workspace()?.spaces.find((s) => s.id === spaceId);
                if ((target?.view ?? "main") !== windowLabel) setMoveRequest(spaceId);
                else if (remote && remoteTabs) remoteTabs.switchSpace(spaceId);
                else act({ kind: "switchSpace", spaceId });
              }}
              switchTab={(tabId) =>
                remote && remoteTabs
                  ? remoteTabs.focusTab(tabId)
                  : act({ kind: "focusTab", tabId })
              }
              spaces={workspace()?.spaces ?? []}
              activeSpaceId={meta()?.id}
              tabs={space()?.tabs ?? []}
              activeTab={active()}
              searchable={!!paneRuntime.search()}
              root={root()}
              env={environment() ?? { kind: "local" }}
              showHidden={!!prefs?.value?.showHidden}
              onOpenFile={(path, line, column, side) =>
                void openPaletteFile(path, line, column, side).catch(reportError)
              }
              saveAs={
                paneRuntime.editor()?.saveAs
                  ? () =>
                      void runPaneAction(() => paneRuntime.editor()?.saveAs?.())
                  : undefined
              }
              launchAgents={() => launchAgents()}
              insertCommand={paneRuntime.terminal()?.insertCommand}
              onDismiss={() => setPalette(null)}
            />
          </Loading>
        )}
      </Show>
      <Show when={dialog()?.kind === "editor" && meta()}>
        {(s) => (
          <Loading>
            <NewFileDialog
              root={root()}
              spaceId={s().id}
              env={s().env}
              dismiss={() => setDialog(null)}
            />
          </Loading>
        )}
      </Show>
      <Show when={agentLaunchDialog()} keyed>
        {(launch) => {
          const closeLauncher = () => setDialog(null);
          const content = () => (
            <Show when={meta()}>
              {(s) => (
                <Loading
                  fallback={
                    <p class="text-sm text-muted-foreground">Loading agents…</p>
                  }
                >
                  <AgentLauncher
                    spaceId={s().id}
                    cwd={root()}
                    env={environment()}
                    commands={
                      (prefs ?? remotePrefs)?.value?.agentLaunchCommands
                    }
                    onRemoteLaunch={
                      remote
                        ? (title, request) => {
                            closeLauncher();
                            // Hooks first, so the agent finds them on start.
                            const hooks = request.hooks
                              ? commands
                                  .agentEnableHooks(request.agent)
                                  .catch(() => undefined)
                              : Promise.resolve();
                            void hooks.then(() =>
                              remoteTabs?.launchAgents(
                                title,
                                request.instances,
                                request.command,
                              ),
                            );
                          }
                        : undefined
                    }
                    onBack={() => {
                      closeLauncher();
                      launch.back?.();
                    }}
                    onLaunched={(tabId, request, ownerId) => {
                      terminalFeature?.launch(tabId, ownerId, request);
                      closeLauncher();
                    }}
                    onManageAgents={() => settings("cli-agents")}
                  />
                </Loading>
              )}
            </Show>
          );
          return launch.anchor ? (
            <Loading>
              <AgentLauncherPopover
                anchor={launch.anchor}
                label="Launch agents"
                offset={6}
                class="w-[340px] max-w-[calc(100vw-16px)] gap-0 overflow-hidden rounded-2xl p-1.5"
                onClose={closeLauncher}
              >
                {content()}
              </AgentLauncherPopover>
            </Loading>
          ) : (
            <Dialog title="Launch agents" onDismiss={closeLauncher}>
              {content()}
            </Dialog>
          );
        }}
      </Show>
      {__TERAX_BENCH__ && BenchBridge && (
        <Loading>
          <BenchBridge
            space={space}
            spaceId={() => meta()?.id}
            renderer={() => prefs?.value?.terminalRenderer ?? "auto"}
          />
        </Loading>
      )}
      <CloseDialog
        plan={close.pending()}
        tabs={panels()}
        onCancel={() => {
          close.cancel();
        }}
        onConfirm={async (optOut) => {
          await close.confirm(optOut);
        }}
      />
      <Show when={pendingTabClose() !== null}>
        {(() => {
          const id = pendingTabClose()!;
          const tab = pendingTabCloseTab();
          const terminal = tab?.kind === "terminal";
          const plan: ClosePlan = {
            target: { kind: "tab", tabId: id },
            closeTabIds: [id],
            leafIds: [],
            dirtyTabIds: terminal ? [] : [id],
            busyLeafIds: terminal ? [id] : [],
            affectedSpaceIds: [],
            closeWindow: false,
          };
          return (
            <Prompt
              plan={plan}
              tabs={panels()}
              onCancel={() => setPendingTabClose(null)}
              onConfirm={async (optOut) => {
                setPendingTabClose(null);
                if (optOut) {
                  try {
                    await commands.settingsUpdate(
                      { confirmCloseRunningTerminal: false },
                      true,
                    );
                  } catch (error) {
                    console.error("close-confirmation opt-out failed", error);
                  }
                }
                void remoteTabs?.closeTab(id, true).catch(reportError);
              }}
            />
          );
        })()}
      </Show>
      <Show when={deletedCloseResolver()}>
        {(() => {
          const ids = deletedCloseIds();
          const plan: ClosePlan = {
            target: {
              kind: "deletedPaths",
              env: environment() ?? { kind: "local" },
              paths: [],
              dirty: false,
            },
            closeTabIds: ids,
            leafIds: [],
            dirtyTabIds: ids,
            busyLeafIds: [],
            affectedSpaceIds: [],
            closeWindow: false,
          };
          return (
            <Prompt
              plan={plan}
              tabs={panels()}
              onCancel={() => {
                deletedCloseResolver()?.(false);
                setDeletedCloseResolver(null);
                setDeletedCloseIds([]);
              }}
              onConfirm={async () => {
                deletedCloseResolver()?.(true);
                setDeletedCloseResolver(null);
                setDeletedCloseIds([]);
              }}
            />
          );
        })()}
      </Show>
    </div>
  );
  return (
    <LspProvider
      native={native || remote}
      settings={(native ? prefs?.value : remotePrefs?.value) ?? undefined}
      environment={environment()}
    >
      {shell()}
    </LspProvider>
  );
}
