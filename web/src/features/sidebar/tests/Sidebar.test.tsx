import { createSidebar, Sidebar } from "@/features/sidebar/Sidebar";
import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("restores persisted view, collapse and width; saves only user width changes", async () => {
  vi.useFakeTimers();
  localStorage.setItem("terax.sidebar.width", "310");
  localStorage.setItem("terax.sidebar.collapsed", "1");
  localStorage.setItem("terax.sidebar.view", "source-control");
  let controller!: ReturnType<typeof createSidebar>;
  const ui = render(() => {
    controller = createSidebar();
    return (
      <Sidebar
        controller={controller}
        changedCount={3}
        renderView={(view) => <div data-testid="view">{view}</div>}
      >
        <div>Workspace</div>
      </Sidebar>
    );
  });
  await Promise.resolve();
  flush();
  const separator = ui.getByRole("separator");
  expect(separator.getAttribute("aria-valuenow")).toBe("0");
  expect(
    ui
      .getByTestId("view")
      .closest("[aria-hidden]")
      ?.getAttribute("aria-hidden"),
  ).toBe("true");
  controller.toggle();
  flush();
  expect(ui.getByTestId("view").textContent).toBe("source-control");
  expect(separator.getAttribute("aria-valuenow")).toBe("31");
  expect(localStorage.getItem("terax.sidebar.collapsed")).toBe("0");

  fireEvent.keyDown(separator, { key: "End" });
  flush();
  expect(separator.getAttribute("aria-valuenow")).toBe("48");
  expect(localStorage.getItem("terax.sidebar.width")).toBe("310");
  await vi.advanceTimersByTimeAsync(200);
  expect(localStorage.getItem("terax.sidebar.width")).toBe("480");

  const git = ui.getByRole("button", { name: "Git" });
  const files = ui.getByRole("button", { name: "Files" });
  expect(git.getAttribute("aria-description")).toBe("3");
  expect(git.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(files);
  flush();
  expect(files.getAttribute("aria-pressed")).toBe("true");
  expect(git.getAttribute("aria-pressed")).toBe("false");
  expect(localStorage.getItem("terax.sidebar.view")).toBe("explorer");

  controller.toggle();
  flush();
  await vi.advanceTimersByTimeAsync(200);
  expect(localStorage.getItem("terax.sidebar.collapsed")).toBe("1");
  expect(localStorage.getItem("terax.sidebar.width")).toBe("480");
});

it("normalizes a stale stored view (panels/other) to explorer", async () => {
  for (const stale of ["panels", "other"]) {
    localStorage.setItem("terax.sidebar.view", stale);
    let controller!: ReturnType<typeof createSidebar>;
    const ui = render(() => {
      controller = createSidebar();
      return (
        <Sidebar
          controller={controller}
          renderView={(view) => <div data-testid="view">{view}</div>}
        >
          <div>Workspace</div>
        </Sidebar>
      );
    });
    flush();
    expect(ui.getByTestId("view").textContent).toBe("explorer");
    cleanup();
  }
});

it("reveals Files and restores the preceding focus on repeated explorer focus", async () => {
  localStorage.setItem("terax.sidebar.collapsed", "1");
  localStorage.setItem("terax.sidebar.view", "source-control");
  let explorer!: HTMLButtonElement;
  let controller!: ReturnType<typeof createSidebar>;
  const ui = render(() => {
    controller = createSidebar(() => ({
      focus: () => explorer.focus(),
      isFocused: () => document.activeElement === explorer,
    }));
    return (
      <Sidebar
        controller={controller}
        renderView={(view) =>
          view === "explorer" ? (
            <button ref={explorer} type="button">
              Explorer
            </button>
          ) : (
            <div>Git panel</div>
          )
        }
      >
        <button type="button">Pane</button>
      </Sidebar>
    );
  });
  await Promise.resolve();
  flush();
  const pane = ui.getByRole("button", { name: "Pane" });
  pane.focus();
  controller.toggleExplorerFocus();
  flush();
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  expect(document.activeElement).toBe(
    ui.getByRole("button", { name: "Explorer" }),
  );
  controller.toggleExplorerFocus();
  expect(document.activeElement).toBe(pane);
});

/** The sidebar of one window, with a switch for Agent Orchestration. */
function withAgents(on: boolean) {
  const [agents, setAgents] = createSignal(on);
  let controller!: ReturnType<typeof createSidebar>;
  const ui = render(() => {
    controller = createSidebar(undefined, agents);
    return (
      <Sidebar
        controller={controller}
        agents={agents()}
        renderView={(view) => <div data-testid="view">{view}</div>}
      >
        <div>Workspace</div>
      </Sidebar>
    );
  });
  flush();
  return {
    ui,
    controller,
    set(value: boolean) {
      setAgents(value);
      flush();
    },
    icons: () =>
      [...ui.container.querySelectorAll("button[aria-pressed]")].map((b) =>
        b.getAttribute("aria-label"),
      ),
    shown: () => ui.getByTestId("view").textContent,
  };
}

it("shows Agents only while orchestration is on, live", () => {
  const { icons, set } = withAgents(false);
  expect(icons()).toEqual(["Files", "Git", "Problems", "Diagrams"]);
  set(true);
  expect(icons()).toEqual(["Files", "Git", "Problems", "Agents", "Diagrams"]);
  set(false);
  expect(icons()).not.toContain("Agents");
});

it("shows Files when the open Agents view goes away, or is the saved start view", () => {
  localStorage.setItem("terax.sidebar.view", "agents");
  const { ui, shown, set } = withAgents(false);
  expect(shown()).toBe("explorer");
  expect(
    ui.getByRole("button", { name: "Files" }).getAttribute("aria-pressed"),
  ).toBe("true");
  set(true);
  expect(shown()).toBe("agents");
  set(false);
  expect(shown()).toBe("explorer");
});

it("shows the first visible view when Files is hidden", () => {
  localStorage.setItem("terax.sidebar.view", "agents");
  localStorage.setItem("terax.sidebar.native", "agents,problems,source-control");
  const { shown, icons } = withAgents(false);
  expect(shown()).toBe("problems");
  expect(icons()).toEqual(["Problems", "Git"]);
});

it("keeps the saved place of Agents while it is not available", async () => {
  HTMLDialogElement.prototype.showModal ??= () => undefined;
  HTMLDialogElement.prototype.close ??= () => undefined;
  localStorage.setItem("terax.sidebar.native", "explorer,agents,source-control");
  const { ui, icons, set } = withAgents(false);
  fireEvent.click(ui.getByRole("button", { name: "Customize sidebar" }));
  const save = await ui.findByText("Save");
  expect(ui.queryByRole("checkbox", { name: "Agents", hidden: true })).toBeNull();
  fireEvent.click(save);
  flush();
  expect(localStorage.getItem("terax.sidebar.native")).toBe(
    "explorer,agents,source-control",
  );
  set(true);
  expect(icons()).toEqual(["Files", "Agents", "Git"]);
});
