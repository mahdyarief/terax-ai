import type { AgentEntity_Serialize, Tab_Serialize } from "@/core/commands";
import type { RemoteTab } from "@/web/tabs";
import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterEach, expect, it, vi } from "vitest";
import { SidebarRail } from "../SidebarRail";
import WorkspaceAgents, {
  formatElapsed,
  type WorkersBoard,
  workspaceAgents,
} from "../WorkspaceAgents";

const mocks = vi.hoisted(() => ({
  agentHooksStatus: vi.fn(),
  agentEnableHooks: vi.fn(),
}));
vi.mock("@/core/commands", () => ({ commands: mocks }));

afterEach(() => {
  vi.resetAllMocks();
  cleanup();
  localStorage.clear();
});
const tabs = [1, 2, 3].map((id) => ({
  id,
  title: `Tab ${id}`,
  kind: "terminal",
  private: id === 3,
})) as Tab_Serialize[];

const entity = (over: Partial<AgentEntity_Serialize> = {}) =>
  ({
    ptyId: null,
    tabId: 1,
    leafId: 7,
    activity: null,
    session: {
      ptyId: 1,
      paneId: null,
      agent: "claude",
      state: "working",
      waitingReason: null,
      sessionId: null,
      transcriptPath: null,
      cwd: null,
      lastMessage: null,
      lastPrompt: null,
      currentTool: null,
      runningTools: {},
      subagents: {},
      pendingPermissions: [],
      turn: 0,
      provenance: "hook",
      startedAt: 1000,
      updatedAt: 2000,
      stateSince: 1500,
      attentionSince: null,
    },
    managed: null,
    ...over,
  }) as AgentEntity_Serialize;

const remote = (over: Partial<RemoteTab> = {}) =>
  ({
    window: "main",
    id: 1,
    title: "Tab 1",
    kind: "terminal",
    spaceId: "here",
    agent: { kind: "codex", state: "working" },
    ...over,
  }) as RemoteTab;

it("limits remote status to non-private tabs in this workspace", () => {
  const remoteTabs = tabs.map((tab) => ({
    ...tab,
    window: "main",
    spaceId: tab.id === 2 ? "other" : "here",
    agent: { kind: "codex", state: "working" },
  })) as RemoteTab[];
  expect(workspaceAgents("here", tabs, undefined, remoteTabs)).toEqual([
    { tabId: 1, name: "Codex", title: "Tab 1", status: "working" },
  ]);
});

it("dedupes the same active leaf across native entity and remote snapshot", () => {
  const remoteTabs = [
    remote({
      agent: { kind: "codex", state: "working", pane: 7 },
      panes: [{ leafId: 7, ptyId: 1, active: true }],
    }),
    remote({ agent: { kind: "codex", state: "working" } }),
  ];
  expect(
    workspaceAgents("here", tabs, { a: entity(), b: entity() }, [
      remoteTabs[0],
    ]),
  ).toEqual([
    {
      tabId: 1,
      leafId: 7,
      title: "Tab 1",
      name: "Claude Code",
      status: "working",
      updatedAt: 2000,
    },
  ]);
});

it("keeps split-pane agents separate and dedupes only the active leaf", () => {
  const remoteTabs = [
    remote({
      agent: { kind: "codex", state: "attention", pane: 8 },
      panes: [
        { leafId: 8, ptyId: 2, active: false },
        { leafId: 7, ptyId: 1, active: true },
      ],
    }),
  ];
  const rows = workspaceAgents(
    "here",
    tabs,
    {
      a: entity(),
      b: entity({
        leafId: 8,
        session: { ...entity().session!, agent: "codex" },
      }),
    },
    remoteTabs,
  );
  expect(rows.map((r) => [r.leafId, r.name, r.status])).toEqual([
    [7, "Claude Code", "working"],
    [8, "Codex", "working"],
  ]);
});

it("attributes a remote-only tab to its agent pane, not the active pane", () => {
  const open = vi.fn();
  const remoteTabs = [
    remote({
      agent: { kind: "codex", state: "working", pane: 4 },
      panes: [
        { leafId: 4, ptyId: 1, active: false },
        { leafId: 9, ptyId: 2, active: true },
      ],
    }),
  ];
  const ui = render(() => (
    <WorkspaceAgents
      name="Research"
      spaceId="here"
      tabs={tabs}
      remoteTabs={remoteTabs}
      open={open}
    />
  ));
  fireEvent.click(ui.getByRole("button", { name: /Codex/ }));
  expect(open).toHaveBeenCalledWith(1, 4);
});

it("drops private, foreign and stale agents", async () => {
  expect(
    workspaceAgents(
      "here",
      tabs,
      {
        privateTab: entity({ tabId: 3, leafId: 1 }),
        foreign: entity({ tabId: 5, leafId: 2 }),
      },
      [remote({ spaceId: "other" }), remote({ id: 3 })],
    ),
  ).toEqual([]);

  const [entities, setEntities] = createSignal<
    Record<string, AgentEntity_Serialize> | undefined
  >({ a: entity() });
  const ui = render(() => (
    <WorkspaceAgents
      name="Research"
      spaceId="here"
      tabs={tabs}
      entities={entities()}
      open={vi.fn()}
    />
  ));
  expect(ui.getByRole("button", { name: /Claude Code/ })).toBeTruthy();
  setEntities({});
  await vi.waitFor(() =>
    expect(ui.queryByRole("button", { name: /Claude Code/ })).toBeNull(),
  );
  expect(ui.getByText(/^No agents here yet/)).toBeTruthy();
});

it("opens the native agent pane and excludes absent tabs", () => {
  const open = vi.fn();
  const agent = {
    tabId: 1,
    leafId: 7,
    session: { agent: "claude", state: "working" },
  } as AgentEntity_Serialize;
  const ui = render(() => (
    <WorkspaceAgents
      name="Research"
      spaceId="here"
      tabs={tabs}
      entities={{ a: agent, b: { ...agent, tabId: 9 } }}
      open={open}
    />
  ));
  fireEvent.click(ui.getByRole("button", { name: /Claude Code/ }));
  expect(open).toHaveBeenCalledWith(1, 7);
});

it("shows the accepted status, not a stale out-of-order replay", async () => {
  const done = entity({
    session: { ...entity().session!, state: "done", updatedAt: 3000 },
  });
  const stale = entity({
    session: { ...entity().session!, state: "working", updatedAt: 2000 },
  });
  const [entities, setEntities] = createSignal<
    Record<string, AgentEntity_Serialize> | undefined
  >({ a: done });
  const ui = render(() => (
    <WorkspaceAgents
      name="Research"
      spaceId="here"
      tabs={tabs}
      entities={entities()}
      open={vi.fn()}
    />
  ));
  await vi.waitFor(() =>
    expect(
      ui.getByRole("button", { name: /Claude Code/ }).textContent,
    ).toContain("Done"),
  );
  setEntities({ a: stale });
  // The stale replay is folded away, so the accepted `done` stays displayed.
  await new Promise((r) => setTimeout(r, 0));
  const label = ui.getByRole("button", { name: /Claude Code/ }).textContent;
  expect(label).toBe("Claude CodeDone");
});

it("formats elapsed time from an existing timestamp without polling", () => {
  expect(formatElapsed(1000, 1000)).toBe("0s ago");
  expect(formatElapsed(1000, 61_000)).toBe("1m ago");
  expect(formatElapsed(1000, 1000 + 3 * 3_600_000)).toBe("3h ago");
  expect(formatElapsed(1000, 1000 + 2 * 86_400_000)).toBe("2d ago");
  expect(formatElapsed(2000, 1000)).toBe("0s ago");
});

it("restores visible icons in order, dropping duplicate and stale ids", () => {
  localStorage.setItem(
    "terax.sidebar.native",
    "agents,missing,agents,explorer,desktop",
  );
  const ui = render(() => <SidebarRail view="agents" onSelect={vi.fn()} />);
  expect(
    ui.getAllByRole("button").map((b) => b.getAttribute("aria-label")),
  ).toEqual(["Agents", "Files", "Customize sidebar"]);
});

it("shows the coordinator, its workers indented once, then other agents", () => {
  const ui = render(() => (
    <WorkspaceAgents
      name="Research"
      spaceId="here"
      tabs={tabs}
      entities={{
        worker: entity({
          tabId: 2,
          leafId: 8,
          session: { ...entity().session!, agent: "codex" },
        }),
        other: entity({
          tabId: 1,
          leafId: 7,
          session: { ...entity().session!, agent: "grok", state: "idle" },
        }),
      }}
      workers={{
        coordinator: {
          tabId: 9,
          name: "coordinator",
          state: "running",
          provider: "claude",
        },
        children: [
          {
            tabId: 2,
            tabName: "backend",
            provider: "codex",
            status: "running",
          },
          { tabId: 4, tabName: "tests", provider: "codex", status: "running" },
        ],
      }}
      open={vi.fn()}
    />
  ));
  const labels = ui
    .getAllByRole("button")
    .map((button) => button.getAttribute("data-agent-row"));
  expect(labels).toEqual(["coordinator", "worker", "worker", "other"]);
  const rows = ui.getAllByRole("button", { name: /Codex|Claude Code|Grok/ });
  // One button per agent: worker tab 2 from entities and from the list is one row.
  const codex = rows.filter((row) => row.textContent?.includes("Codex"));
  expect(codex).toHaveLength(2);
  expect(codex[0].getAttribute("data-child")).toBe("true");
  expect(codex[0].className).toContain("pl-8");
  const grok = rows.find((row) => row.textContent?.includes("Grok"))!;
  expect(grok.getAttribute("data-child")).toBeNull();
  expect(grok.className).toContain("pl-4");
});

it("offers Let it use workers to other detected agents in a local Space", () => {
  const adopt = vi.fn();
  const entities = {
    coordinator: entity({ tabId: 1, leafId: 7 }),
    other: entity({
      tabId: 2,
      leafId: 8,
      session: { ...entity().session!, agent: "codex" },
    }),
  };
  const ui = render(() => (
    <WorkspaceAgents
      name="Research"
      spaceId="here"
      tabs={tabs}
      entities={entities}
      workers={{
        coordinator: {
          tabId: 1,
          name: "coordinator",
          state: "ended",
          provider: "claude",
        },
        children: [],
      }}
      local
      adopt={adopt}
      open={vi.fn()}
    />
  ));
  fireEvent.click(ui.getByRole("button", { name: "Let it use workers" }));
  expect(adopt).toHaveBeenCalledWith(2, 8);
  cleanup();

  const remote = render(() => (
    <WorkspaceAgents
      name="Research"
      spaceId="here"
      tabs={tabs}
      entities={entities}
      workers={{
        coordinator: {
          tabId: 1,
          name: "coordinator",
          state: "ended",
          provider: "claude",
        },
        children: [],
      }}
      local={false}
      adopt={adopt}
      open={vi.fn()}
    />
  ));
  expect(
    remote.queryByRole("button", { name: "Let it use workers" }),
  ).toBeNull();
});

it("hides Let it use workers while a coordinator runs and shows it after it ended", () => {
  const [workers, setWorkers] = createSignal<WorkersBoard>({
    coordinator: {
      tabId: 1,
      name: "coordinator",
      state: "running",
      provider: "claude",
    },
    children: [],
  });
  const entities = {
    coordinator: entity({ tabId: 1, leafId: 7 }),
    other: entity({
      tabId: 2,
      leafId: 8,
      session: { ...entity().session!, agent: "codex" },
    }),
  };
  const ui = render(() => (
    <WorkspaceAgents
      name="Research"
      spaceId="here"
      tabs={tabs}
      entities={entities}
      workers={workers()}
      local
      adopt={vi.fn()}
      open={vi.fn()}
    />
  ));
  expect(ui.queryByRole("button", { name: "Let it use workers" })).toBeNull();
  setWorkers({
    coordinator: {
      tabId: 1,
      name: "coordinator",
      state: "ended",
      provider: "claude",
    },
    children: [],
  });
  flush();
  expect(ui.getByRole("button", { name: "Let it use workers" })).toBeTruthy();
});

it("offers no button for an agent without a known pane", () => {
  const ui = render(() => (
    <WorkspaceAgents
      name="Research"
      spaceId="here"
      tabs={tabs}
      remoteTabs={[remote({ agent: { kind: "codex", state: "working" } })]}
      local
      adopt={vi.fn()}
      open={vi.fn()}
    />
  ));
  expect(ui.getByRole("button", { name: /Codex/ })).toBeTruthy();
  expect(ui.queryByRole("button", { name: "Let it use workers" })).toBeNull();
});

const silent = (agent = "codex") => ({
  a: entity({
    session: {
      ...entity().session!,
      agent,
      state: "starting",
      provenance: "process",
    },
  }),
});
const panel = (props: Partial<Parameters<typeof WorkspaceAgents>[0]> = {}) =>
  render(() => (
    <WorkspaceAgents
      name="Research"
      spaceId="here"
      tabs={tabs}
      entities={silent()}
      open={vi.fn()}
      local
      {...props}
    />
  ));

it("offers one button for missing hooks and says what to do next", async () => {
  mocks.agentHooksStatus.mockResolvedValue(false);
  mocks.agentEnableHooks.mockResolvedValue(null);
  const ui = panel();
  expect(ui.getByRole("button", { name: /Codex/ }).textContent).toContain(
    "Running",
  );
  const button = await ui.findByRole("button", { name: "Turn on status" });
  expect(mocks.agentEnableHooks).not.toHaveBeenCalled();
  fireEvent.click(button);
  await ui.findByText(/Restart Codex.*trust new hooks/);
  expect(mocks.agentEnableHooks).toHaveBeenCalledExactlyOnceWith("codex");
  expect(ui.queryByRole("button", { name: "Turn on status" })).toBeNull();
});

it("says installed hooks are silent instead of offering them", async () => {
  mocks.agentHooksStatus.mockResolvedValue(true);
  const ui = panel();
  await ui.findByText(
    "Codex reports its status after your first message. If it asks about hooks, allow them. If it stays at Starting, close Codex and run codex --no-daemon.",
  );
  expect(ui.queryByText(/has not reported/)).toBeNull();
  // It can report, and has not yet.
  expect(ui.getByRole("button", { name: /Codex/ }).textContent).toBe(
    "CodexStarting",
  );
  expect(ui.queryByRole("button", { name: "Turn on status" })).toBeNull();
});

it("does not put the Codex hint beside a Terax-started worker or coordinator", async () => {
  mocks.agentHooksStatus.mockResolvedValue(true);
  const ui = panel({
    workers: {
      coordinator: {
        tabId: 1,
        name: "lead",
        state: "running",
        provider: "codex",
      },
      children: [],
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  flush();
  expect(mocks.agentHooksStatus).toHaveBeenCalled();
  expect(ui.queryByText(/Codex reports its status/)).toBeNull();
});

it("keeps the old silent text for another agent", async () => {
  mocks.agentHooksStatus.mockResolvedValue(true);
  const ui = panel({ entities: silent("claude") });
  await ui.findByText(/Hooks are on, but Claude Code has not reported yet\./);
});

it("removes the note once Codex reports", async () => {
  mocks.agentHooksStatus.mockResolvedValue(true);
  const [entities, setEntities] = createSignal<
    Record<string, AgentEntity_Serialize> | undefined
  >(silent());
  const ui = render(() => (
    <WorkspaceAgents
      name="Research"
      spaceId="here"
      tabs={tabs}
      entities={entities()}
      open={vi.fn()}
      local
    />
  ));
  await ui.findByText(/Codex reports its status after your first message/);
  setEntities({
    a: entity({
      session: { ...entity().session!, agent: "codex", state: "working" },
    }),
  });
  await vi.waitFor(() => expect(ui.queryByText(/Codex reports/)).toBeNull());
  expect(ui.getByRole("button", { name: /Codex/ })).toBeTruthy();
});

it("keeps the button and shows why turning on failed", async () => {
  mocks.agentHooksStatus.mockResolvedValue(false);
  mocks.agentEnableHooks.mockRejectedValue("not allowed");
  const ui = panel();
  fireEvent.click(await ui.findByRole("button", { name: "Turn on status" }));
  expect((await ui.findByRole("alert")).textContent).toContain("not allowed");
  expect(ui.getByRole("button", { name: "Turn on status" })).toBeTruthy();
});

it("asks nothing about reporting, hookless or distant agents", async () => {
  panel({ entities: { a: entity() } });
  panel({ entities: silent("grok") });
  panel({ local: false });
  await new Promise((r) => setTimeout(r, 0));
  expect(mocks.agentHooksStatus).not.toHaveBeenCalled();
});

it("shows a silent agent of a browser tab as running", () => {
  const rows = workspaceAgents("here", tabs, undefined, [
    remote({ agent: { kind: "codex", state: "idle", silent: true } }),
  ]);
  expect(rows[0]).toMatchObject({ status: "running", silent: "codex" });
});

it("shows only the present state of an agent that went through several", () => {
  const at = (state: string, updatedAt: number) => ({
    a: entity({
      session: { ...entity().session!, state, updatedAt } as never,
    }),
  });
  const [entities, setEntities] = createSignal(at("idle", 1));
  const ui = render(() => (
    <WorkspaceAgents
      name="Research"
      spaceId="here"
      tabs={tabs}
      entities={entities()}
      open={vi.fn()}
    />
  ));
  const row = () =>
    ui.getByRole("button", { name: /Claude Code/ }).textContent;
  expect(row()).toBe("Claude CodeIdle");
  let time = 1;
  for (const [state, text] of [
    ["working", "Running"],
    ["needs-approval", "Needs you"],
    ["done", "Done"],
    ["idle", "Idle"],
  ]) {
    setEntities(at(state, ++time));
    flush();
    expect(row()).toBe(`Claude Code${text}`);
  }
});

it("opens the launcher from the empty panel", () => {
  const launch = vi.fn();
  const ui = panel({ entities: {}, launch });
  fireEvent.click(ui.getByRole("button", { name: "Launch agents" }));
  expect(launch).toHaveBeenCalledOnce();
});

it("shows Freebuff as running or quiet, never as done, and offers no hooks", () => {
  const since = new Date(2026, 0, 2, 14, 3).getTime();
  const freebuff = (quietSince: number | null, updatedAt: number) => {
    const base = entity();
    return entity({
      activity: "idle",
      session: {
        ...base.session!,
        agent: "freebuff",
        state: "starting",
        provenance: "process",
        quietSince,
        updatedAt,
      },
    });
  };
  const [entities, setEntities] = createSignal({ a: freebuff(null, 1) });
  const ui = render(() => (
    <WorkspaceAgents
      spaceId="here"
      name="Here"
      tabs={tabs}
      entities={entities()}
      open={vi.fn()}
      local
    />
  ));
  const row = () => ui.getByRole("button", { name: /Freebuff/ });
  expect(row().textContent).toBe("FreebuffRunning");
  setEntities({ a: freebuff(since, 2) });
  flush();
  expect(row().textContent).toMatch(/^FreebuffQuiet since \D*0?(14|2):03/);
  setEntities({ a: freebuff(null, 3) });
  flush();
  // No trail of states that only say whether it prints.
  expect(row().textContent).toBe("FreebuffRunning");
  expect(mocks.agentHooksStatus).not.toHaveBeenCalled();

  const remoteRow = workspaceAgents("here", tabs, undefined, [
    remote({ agent: { kind: "freebuff", state: "quiet", silent: true, pane: 7, quietSince: since } }),
  ])[0];
  expect(remoteRow).toMatchObject({ status: "quiet", quietSince: since });
});
