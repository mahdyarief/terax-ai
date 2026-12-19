import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileRowHoverCard } from "../FileRowHoverCard";

describe("FileRowHoverCard DOM", () => {
  afterEach(() => cleanup());

  it("renders the row button as the trigger with no display:contents element", () => {
    render(() => (
      <FileRowHoverCard
        path="/workspace/src/main.ts"
        name="main.ts"
        onOpenFile={() => {}}
      >
        {(triggerProps: any) => (
          <button type="button" data-testid="row-btn" {...triggerProps}>
            main.ts
          </button>
        )}
      </FileRowHoverCard>
    ));
    const btn = screen.getByTestId("row-btn");
    expect(btn.tagName).toBe("BUTTON");
    const all = document.querySelectorAll("*");
    let hasContents = false;
    all.forEach((el) => {
      const style = (el as HTMLElement).style;
      if (style && style.display === "contents") hasContents = true;
    });
    expect(hasContents).toBe(false);
  });

  it("renders an Open button that calls onOpenFile with the path", async () => {
    const onOpen = vi.fn();
    render(() => (
      <FileRowHoverCard
        path="/workspace/src/main.ts"
        name="main.ts"
        onOpenFile={onOpen}
        forceMount
      >
        {(triggerProps: any) => (
          <button type="button" data-testid="row-btn" {...triggerProps}>
            main.ts
          </button>
        )}
      </FileRowHoverCard>
    ));
    const openBtn = screen.getByRole("button", { name: "Open" });
    fireEvent.click(openBtn);
    expect(onOpen).toHaveBeenCalledWith("/workspace/src/main.ts");
  });

  it("shows the git status label for a modified file", async () => {
    render(() => (
      <FileRowHoverCard
        path="/workspace/src/main.ts"
        name="main.ts"
        gitStatusCode="M"
        onOpenFile={() => {}}
        forceMount
      >
        {(triggerProps: any) => (
          <button type="button" data-testid="row-btn" {...triggerProps}>
            main.ts
          </button>
        )}
      </FileRowHoverCard>
    ));
    expect(screen.getByText("Modified")).toBeTruthy();
  });
});
