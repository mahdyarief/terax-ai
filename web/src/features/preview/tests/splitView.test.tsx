import { commands } from "@/core/commands";
import { previewRegistry } from "@/features/preview/registry";
import { pendingSplitTabs } from "@/features/preview/splitIntent";
import { fireEvent, render } from "@solidjs/testing-library";
import { createRoot } from "solid-js";
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("@/features/markdown", () => ({
  MarkdownPreviewPane: (props: any) => (
    <div>
      <button type="button" onClick={() => props.onSetView("rendered")}>
        Rendered
      </button>
      <button type="button" onClick={() => props.onSetView("split")}>
        Split
      </button>
      <button type="button" onClick={() => props.onSetView("raw")}>
        Raw
      </button>
    </div>
  ),
}));

beforeEach(() => {
  pendingSplitTabs.clear();
});

it("clicking Split from rendered view opens Split and Raw opens Raw", async () => {
  const open = vi.spyOn(commands, "workspaceCommand").mockResolvedValue(17);
  const { reg, dispose } = createRoot((dispose) => {
    const { registry } = previewRegistry({
      spaceId: () => "work",
      workspace: () => ({ kind: "local" }) as any,
      root: () => "/work",
    });
    return { reg: registry, dispose };
  });
  try {
    const view = render(() =>
      reg.markdown({
        kind: "markdown",
        tab: { id: 42, path: "/work/README.md" } as any,
        visible: true,
      }),
    );
    const splitBtn = await view.findByRole("button", { name: "Split" });
    fireEvent.click(splitBtn);
    expect(open).toHaveBeenLastCalledWith({
      kind: "setMarkdownView",
      tabId: 42,
      rendered: false,
    });
    expect(pendingSplitTabs.has(42)).toBe(true);

    const rawBtn = view.getByRole("button", { name: "Raw" });
    fireEvent.click(rawBtn);
    expect(open).toHaveBeenLastCalledWith({
      kind: "setMarkdownView",
      tabId: 42,
      rendered: false,
    });
    // split intent remains only when split was requested (raw doesn't clear it, but it also doesn't set it)
  } finally {
    dispose();
    open.mockRestore();
  }
});

it("clears pendingSplitTabs when server command fails", async () => {
  const open = vi
    .spyOn(commands, "workspaceCommand")
    .mockRejectedValue(new Error("boom"));
  const { reg, dispose } = createRoot((dispose) => {
    const { registry } = previewRegistry({
      spaceId: () => "work",
      workspace: () => ({ kind: "local" }) as any,
      root: () => "/work",
    });
    return { reg: registry, dispose };
  });
  try {
    const view = render(() =>
      reg.markdown({
        kind: "markdown",
        tab: { id: 7, path: "/work/README.md" } as any,
        visible: true,
      }),
    );
    const splitBtn = await view.findByRole("button", { name: "Split" });
    fireEvent.click(splitBtn);
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(pendingSplitTabs.has(7)).toBe(false);
  } finally {
    dispose();
    open.mockRestore();
  }
});
