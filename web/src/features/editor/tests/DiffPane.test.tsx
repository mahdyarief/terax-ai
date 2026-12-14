import { AiDiffPane } from "@/features/editor/DiffPane";
import { cleanup, fireEvent, render } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/core/fonts", () => ({ detectMonoFontFamily: () => "monospace" }));
vi.mock("@/core/state", () => ({
  useTopic: () => ({
    value: { originalContent: "before\n", proposedContent: "after\n" },
  }),
}));
vi.mock("@/features/editor/editorPreferences", async (original) => {
  const module =
    await original<typeof import("@/features/editor/editorPreferences")>();
  return {
    ...module,
    useEditorPreferences: () => () => module.defaultEditorPreferences,
  };
});
afterEach(cleanup);

it("surfaces a failed review decision and leaves the pending status intact", async () => {
  const review = vi.fn(async () => {
    throw new Error("The displaced version was preserved");
  });
  const view = render(() => (
    <AiDiffPane
      tab={{
        kind: "ai-diff",
        id: 1,
        title: "Review",
        cold: false,
        path: "app.txt",
        approvalId: "approve-1",
        status: "pending",
        isNewFile: false,
        reviewTicket: {
          approvalId: "approve-1",
          runId: "run-1",
          spaceId: "space-1",
          paneId: "pane-1",
          ptyInstance: "pty-1",
          contentHash: "hash-1",
          base: { bootId: "boot-1", rev: "1" },
        },
      }}
      review={review}
    />
  ));
  fireEvent.click(view.getByRole("button", { name: "Accept" }));
  expect(await view.findByRole("alert")).toHaveProperty(
    "textContent",
    "Error: The displaced version was preserved",
  );
  expect(review).toHaveBeenCalledWith(
    expect.objectContaining({ approvalId: "approve-1", runId: "run-1" }),
    true,
  );
  expect(view.getByText("Pending review")).toBeDefined();
});
