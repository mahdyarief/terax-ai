import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import type { AgentEntity_Serialize, Tab_Serialize } from "@/core/commands";
import type { RemoteTab } from "@/web/tabs";
import WorkspaceAgents, { workspaceAgents } from "../WorkspaceAgents";
import { SidebarRail } from "../SidebarRail";

afterEach(() => {
  cleanup();
  localStorage.clear();
});
const tabs = [1, 2, 3].map((id) => ({
  id,
  title: `Tab ${id}`,
  kind: "terminal",
  private: id === 3,
})) as Tab_Serialize[];

it("limits remote status to non-private tabs in this workspace", () => {
  const remote = tabs.map((tab) => ({
    ...tab,
    window: "main",
    spaceId: tab.id === 2 ? "other" : "here",
    agent: { kind: "codex", state: "working" },
  })) as RemoteTab[];
  expect(workspaceAgents("here", tabs, undefined, remote)).toEqual([
    { tabId: 1, name: "Codex", title: "Tab 1", status: "working" },
  ]);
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
