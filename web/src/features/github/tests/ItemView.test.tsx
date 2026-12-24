import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";
import { ItemView } from "../ItemView";
import { files, item, repo } from "./data";

const native = vi.hoisted(() => ({
  githubItem: vi.fn(),
  githubFiles: vi.fn(),
  githubMerge: vi.fn(),
  reviewFiles: vi.fn(),
}));
vi.mock("@/core/commands", () => ({ commands: native }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("shows the description, checks and a supplied patch in Review", async () => {
  native.githubItem.mockResolvedValue(
    item({ body: "Preserve the **entire cart**." }),
  );
  native.githubFiles.mockResolvedValue(files());
  render(() => <ItemView item={{ repo, number: 7 }} onClose={() => {}} />);
  await screen.findByText("entire cart");
  fireEvent.click(screen.getByRole("button", { name: /1 check passed/ }));
  await screen.findByText("test");
  fireEvent.click(await screen.findByRole("button", { name: /src\/cart.ts/ }));
  await screen.findByRole("region", { name: "Changes in src/cart.ts" });
  expect(native.reviewFiles).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Undo file" })).toBeNull();
});

it("only merges after confirmation and pins that request to the displayed commit", async () => {
  native.githubItem.mockResolvedValue(item());
  native.githubFiles.mockResolvedValue(files());
  native.githubMerge.mockResolvedValue(null);
  render(() => <ItemView item={{ repo, number: 7 }} onClose={() => {}} />);
  const start = await screen.findByRole("button", { name: "Merge…" });
  fireEvent.click(start);
  await screen.findByRole("dialog", { name: "Squash and merge #7 into main?" });
  expect(native.githubMerge).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(native.githubMerge).not.toHaveBeenCalled();
  fireEvent.click(start);
  fireEvent.click(
    await screen.findByRole("radio", { name: "Rebase and merge" }),
  );
  await screen.findByRole("dialog", { name: "Rebase and merge #7 into main?" });
  fireEvent.click(screen.getByRole("button", { name: "Rebase and merge" }));
  await waitFor(() =>
    expect(native.githubMerge).toHaveBeenCalledWith(repo, 7, "rebase", "h1"),
  );
});
