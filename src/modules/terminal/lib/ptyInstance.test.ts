import { describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));

const { waitForPtyInstanceId } = await import("./ptyInstance");

describe("waitForPtyInstanceId", () => {
  it("gives_up_with_null_after_its_tries", async () => {
    // Before any success: a read that worked is cached for the process.
    invoke.mockRejectedValue(new Error("down"));
    await expect(waitForPtyInstanceId([0, 0])).resolves.toBeNull();
  });

  it("a_boot_whose_link_blinks_still_learns_which_shells_are_live", async () => {
    // Without it every restored pane would open a new shell instead of
    // viewing its running one.
    invoke.mockReset();
    invoke
      .mockRejectedValueOnce(new TypeError("The connection to Terax was lost."))
      .mockResolvedValueOnce("i1");
    await expect(waitForPtyInstanceId([0, 0])).resolves.toBe("i1");
  });
});
