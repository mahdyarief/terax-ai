// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

beforeEach(() => { vi.stubGlobal("ResizeObserver", class { observe(){} disconnect(){} unobserve(){} }); });
afterEach(() => { vi.unstubAllGlobals(); });
import { ChatMessages } from "../ChatMessages";
import type { ChatPart } from "../turnView";

const approval: ChatPart = {
  type: "tool-call",
  toolCallId: "call-1",
  toolName: "run_command",
  state: "approval-requested",
  input: { command: "echo hi" },
  approval: { id: "approval-1" },
};

afterEach(() => cleanup());

it("approval: Approve sends true once", async () => {
  const onApprove = vi.fn();
  render(() => (
    <ChatMessages
      messages={[]}
      busy={true}
      loading={false}
      approvalBusy={false}
      approval={approval}
      onContinue={() => {}}
      onApprove={onApprove}
      onDismissCompaction={() => {}}
      onDismissError={() => {}}
      onError={() => {}}
    />
  ));
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  expect(onApprove).toHaveBeenCalledTimes(1);
  expect(onApprove).toHaveBeenCalledWith("approval-1", true);
});

it("approval: Deny sends false once", async () => {
  const onApprove = vi.fn();
  render(() => (
    <ChatMessages
      messages={[]}
      busy={true}
      loading={false}
      approvalBusy={false}
      approval={approval}
      onContinue={() => {}}
      onApprove={onApprove}
      onDismissCompaction={() => {}}
      onDismissError={() => {}}
      onError={() => {}}
    />
  ));
  fireEvent.click(screen.getByRole("button", { name: "Deny" }));
  expect(onApprove).toHaveBeenCalledTimes(1);
  expect(onApprove).toHaveBeenCalledWith("approval-1", false);
});
