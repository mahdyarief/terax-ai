import { cleanup, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it } from "vitest";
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
});
