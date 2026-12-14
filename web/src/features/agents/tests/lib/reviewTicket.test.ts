// @vitest-environment node
import { describe, expect, it } from "vitest";
import { commands } from "@/core/commands";
import {
  contentHashOf,
  createMockReviewDecidePort,
  reviewTicketForEdit,
} from "../../lib/reviewTicket";

const STAMP = {
  bootId: "boot-1",
  rev: "0",
} as unknown as Parameters<typeof reviewTicketForEdit>[0]["base"];

function edit(proposedContent = "next") {
  return {
    id: "q-1",
    kind: "edit_file",
    path: "/p/a.txt",
    originalContent: "prev",
    proposedContent,
    isNewFile: false,
    description: null,
  } as unknown as Parameters<typeof reviewTicketForEdit>[0]["edit"];
}

describe("review ticket", () => {
  it("digests the exact proposed content", async () => {
    const ticket = await reviewTicketForEdit({
      approvalId: "q-1",
      runId: "run-1",
      spaceId: "space-1",
      paneId: "pane-1",
      ptyInstance: "pty-1",
      edit: edit(),
      base: STAMP,
    });
    expect(ticket.contentHash).toBe(await contentHashOf("next"));
    expect(ticket.base).toEqual(STAMP);
    expect(ticket.runId).toBe("run-1");
  });

  it("mock port consumes a ticket once", async () => {
    const port = createMockReviewDecidePort();
    const ticket = await reviewTicketForEdit({
      approvalId: "q-1",
      runId: "run-1",
      spaceId: "space-1",
      paneId: "pane-1",
      ptyInstance: "pty-1",
      edit: edit(),
      base: STAMP,
    });
    await port.decide(ticket, true);
    await expect(port.decide(ticket, true)).rejects.toThrow(/already decided/);
    expect(port.calls).toHaveLength(1);
  });

  it("frontend never writes reviewed content directly", () => {
    // No exported frontend path may call a write/mutate command for a
    // review: decisions go through the backend dispatcher only.
    const names = Object.keys(commands as Record<string, unknown>);
    expect(names).not.toContain("aiWriteFile");
    expect(names).not.toContain("writeFile");
    expect(names).not.toContain("aiApplyPlan");
  });
});
