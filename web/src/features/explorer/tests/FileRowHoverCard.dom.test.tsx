import { cleanup, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FileRowHoverCard } from "../FileRowHoverCard";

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

});
