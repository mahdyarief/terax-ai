import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileRowHoverCard } from "../FileRowHoverCard";

describe("FileRowHoverCard DOM", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders the row button as the trigger with no display:contents element", () => {
    render(() => (
      <FileRowHoverCard path="/tmp/main.ts" name="main.ts" onOpenFile={() => {}}>
        {(triggerProps: any) => (
          <button type="button" data-testid="row-btn" {...triggerProps}>
            main.ts
          </button>
        )}
      </FileRowHoverCard>
    ));

    const btn = screen.getByTestId("row-btn");
    expect(btn).toBeTruthy();
    const wrapper = btn.parentElement;
    expect(wrapper?.style.display).not.toBe("contents");
  });

  it("shows card after 350ms hover on a file and not before", async () => {
    const onOpen = vi.fn();
    render(() => (
      <FileRowHoverCard
        path="/tmp/main.ts"
        name="main.ts"
        gitStatusCode="M"
        onOpenFile={onOpen}
      >
        {(triggerProps: any) => (
          <button type="button" data-testid="row-btn" {...triggerProps}>
            main.ts
          </button>
        )}
      </FileRowHoverCard>
    ));

    const btn = screen.getByTestId("row-btn");
    fireEvent.pointerEnter(btn, { pointerType: "mouse" });

    await new Promise((r) => setTimeout(r, 300));
    expect(screen.queryByRole("button", { name: "Open" })).toBeNull();

    await new Promise((r) => setTimeout(r, 100));
    const openBtn = screen.getByRole("button", { name: "Open" });
    expect(screen.getByText("Modified")).toBeTruthy();

    fireEvent.click(openBtn);
    expect(onOpen).toHaveBeenCalledWith("/tmp/main.ts");
  });
});
