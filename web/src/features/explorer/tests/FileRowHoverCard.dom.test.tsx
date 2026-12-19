import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileRowHoverCard } from "../FileRowHoverCard";

// (helper removed)

function isContentOpen() {
  const btn = document.querySelector("[data-testid='row-btn']") as HTMLElement | null;
  if (btn && btn.hasAttribute("data-expanded")) return true;
  const el = document.querySelector("[data-popper-positioner] > *") as HTMLElement | null;
  if (el && (el.hasAttribute("data-expanded") || el.getAttribute("data-state") === "open")) return true;
  return false;
}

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

  it("stays open when the row is clicked (pointer still over row)", async () => {
    vi.useFakeTimers();
    try {
      render(() => (
        <FileRowHoverCard path="/workspace/src/main.ts" name="main.ts" onOpenFile={() => {}}>
          {(triggerProps: any) => (
            <button type="button" data-testid="row-btn" {...triggerProps}>
              main.ts
            </button>
          )}
        </FileRowHoverCard>
      ));
      const btn = screen.getByTestId("row-btn");
      fireEvent.pointerEnter(btn, { pointerType: "mouse" });
      fireEvent.pointerMove(btn, { pointerType: "mouse" });
      await vi.advanceTimersByTimeAsync(400);
      expect(isContentOpen()).toBe(true);

      // click the row (pointerdown moves focus in real browsers)
      fireEvent.pointerDown(btn, { pointerType: "mouse", button: 0 });
      fireEvent.mouseDown(btn, { button: 0 });
      fireEvent.focusOut(btn, { relatedTarget: document.body });
      fireEvent.blur(btn, { relatedTarget: document.body });
      fireEvent.pointerUp(btn, { pointerType: "mouse", button: 0 });
      fireEvent.mouseUp(btn, { button: 0 });
      fireEvent.click(btn, { button: 0 });
      await vi.advanceTimersByTimeAsync(200);

      expect(isContentOpen()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not block outside pointerdown or blur when pointer is not over row", async () => {
    render(() => (
      <div>
        <FileRowHoverCard path="/workspace/src/main.ts" name="main.ts" onOpenFile={() => {}}>
          {(triggerProps: any) => (
            <button type="button" data-testid="row-btn" {...triggerProps}>
              main.ts
            </button>
          )}
        </FileRowHoverCard>
        <button type="button" data-testid="outside">outside</button>
      </div>
    ));
    const btn = screen.getByTestId("row-btn");
    const outside = screen.getByTestId("outside");

    // outside pointerdown should not be prevented by our handler
    const pd = new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", button: 0, cancelable: true });
    outside.dispatchEvent(pd);
    expect(pd.defaultPrevented).toBe(false);

    // blur when pointer is not over row should propagate (not stopped)
    // (removed unused blur setup)
    // dispatch directly; our capture listener should not stopImmediatePropagation when not over
    const blurEv = new FocusEvent("blur", { bubbles: true, relatedTarget: outside, cancelable: true });
    const origStop = blurEv.stopImmediatePropagation.bind(blurEv);
    let immediateStopped = false;
    blurEv.stopImmediatePropagation = () => { immediateStopped = true; origStop(); };
    // pointer is not over row
    btn.dispatchEvent(blurEv);
    expect(immediateStopped).toBe(false);
  });
});
