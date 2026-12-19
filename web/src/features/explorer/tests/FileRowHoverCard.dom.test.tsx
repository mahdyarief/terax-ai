import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileRowHoverCard } from "../FileRowHoverCard";

function isContentOpen() {
  const btn = document.querySelector("[data-testid='row-btn']") as HTMLElement | null;
  if (btn && btn.hasAttribute("data-expanded")) return true;
  const el = document.querySelector("[data-popper-positioner] > *") as HTMLElement | null;
  if (el && (el.hasAttribute("data-expanded") || el.getAttribute("data-state") === "open")) return true;
  return false;
}

describe("FileRowHoverCard DOM", () => {
  afterEach(() => cleanup());

  it("renders the row button as the trigger with no wrapper around it", () => {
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
    expect(btn.tagName).toBe("BUTTON");
    // no wrapper span around the trigger (direct element, like React asChild)
    expect(btn.parentElement?.tagName).not.toBe("SPAN");
  });

  it("renders an Open button that calls onOpenFile with the path", async () => {
    const onOpenFile = vi.fn();
    const { unmount } = render(() => (
      <FileRowHoverCard path="/workspace/src/main.ts" name="main.ts" onOpenFile={onOpenFile} forceMount>
        {(triggerProps: any) => (
          <button type="button" {...triggerProps}>
            main.ts
          </button>
        )}
      </FileRowHoverCard>
    ));
    await Promise.resolve();
    const openBtn = Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Open");
    expect(openBtn).toBeTruthy();
    openBtn!.click();
    expect(onOpenFile).toHaveBeenCalledWith("/workspace/src/main.ts");
    unmount();
  });

  it("shows the git status label for a modified file", () => {
    render(() => (
      <FileRowHoverCard
        path="/workspace/src/main.ts"
        name="main.ts"
        gitStatusCode="M"
        onOpenFile={() => {}}
        forceMount
      >
        {(triggerProps: any) => (
          <button type="button" {...triggerProps}>
            main.ts
          </button>
        )}
      </FileRowHoverCard>
    ));
    expect(document.body.textContent).toContain("Modified");
  });

  it("keeps the hover card open when the row is clicked and pointerdown is not preventDefault'd", async () => {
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

      // pointerdown on row must not be preventDefault'd
      const pd = new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", button: 0, cancelable: true });
      btn.dispatchEvent(pd);
      expect(pd.defaultPrevented).toBe(false);

      // click should not close the card
      fireEvent.click(btn, { button: 0 });
      await vi.advanceTimersByTimeAsync(0);
      expect(isContentOpen()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("blur when pointer is not over row does not get cancelled by our handler", () => {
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

    const blurEv = new FocusEvent("blur", { bubbles: true, relatedTarget: outside, cancelable: true });
    let immediateStopped = false;
    const origStop = blurEv.stopImmediatePropagation.bind(blurEv);
    blurEv.stopImmediatePropagation = () => { immediateStopped = true; origStop(); };
    btn.dispatchEvent(blurEv);
    expect(immediateStopped).toBe(false);
  });

  it("Escape and outside click close are handled by Kobalte DismissableLayer (not blocked)", async () => {
    // jsdom note: Kobalte/Solid 2 hover-card can halt reactivity after open in this env,
    // so full close assertions are not reliable here. We verify our code does not block
    // outside pointerdown default behavior and does not prevent Escape keydown.
    vi.useFakeTimers();
    try {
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

      fireEvent.pointerEnter(btn, { pointerType: "mouse" });
      fireEvent.pointerMove(btn, { pointerType: "mouse" });
      await vi.advanceTimersByTimeAsync(400);
      expect(isContentOpen()).toBe(true);

      // outside pointerdown is not preventDefault'd by our code
      const pd = new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", button: 0, cancelable: true });
      outside.dispatchEvent(pd);
      expect(pd.defaultPrevented).toBe(false);

      // Escape keydown is not preventDefault'd by our code
      const kd = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
      btn.dispatchEvent(kd);
      expect(kd.defaultPrevented).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
