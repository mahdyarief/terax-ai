// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flush } from "solid-js";

const { sendInputMock } = vi.hoisted(() => ({ sendInputMock: vi.fn() }));
vi.mock("../api", () => ({ sendInput: sendInputMock }));
vi.mock("@/ui/toast", () => ({ toast: { error: vi.fn() } }));

import {
  createRemoteTerminalFileDrop,
  registerRemotePty,
} from "../terminal/remoteFileDrop";

describe("remote terminal file drop", () => {
  beforeEach(() => {
    sendInputMock.mockReset();
    sendInputMock.mockResolvedValue(undefined);
    document.body.innerHTML = "";
  });
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("updateTarget reports hit/miss and dropPath sends quoted paths to PTY", () => {
    const leaf = document.createElement("div");
    leaf.dataset.terminalDropLeaf = "9";
    document.body.appendChild(leaf);
    (document as any).elementFromPoint = () => leaf;
    registerRemotePty(9, { ptyId: 3, documentNonce: "nonce", session: "sess" });

    const drop = createRemoteTerminalFileDrop();
    expect(drop.updateTarget(5, 5)).toBe(true);
    flush();
    expect(drop.target()).toBe(9);

    const ok = drop.dropPath(["/tmp/a b.txt"], 5, 5);
    expect(ok).toBe(true);
    flush();
    expect(sendInputMock).toHaveBeenCalledTimes(1);
    const [ptyId, bytes, nonce, session] = sendInputMock.mock.calls[0] as [number, Uint8Array, string, string];
    expect(ptyId).toBe(3);
    expect(nonce).toBe("nonce");
    expect(session).toBe("sess");
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain("'/tmp/a b.txt'");
  });

  it("dropPath returns false when no registered PTY", () => {
    const leaf = document.createElement("div");
    leaf.dataset.terminalDropLeaf = "77";
    document.body.appendChild(leaf);
    (document as any).elementFromPoint = () => leaf;

    const drop = createRemoteTerminalFileDrop();
    expect(drop.dropPath(["/tmp/x"], 1, 1)).toBe(false);
    flush();
    expect(sendInputMock).not.toHaveBeenCalled();
  });
});
