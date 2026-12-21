import { commands } from "@/core/commands";
import { setRemoteContext } from "@/core/remoteWorkspace";
import { describe, expect, it, vi } from "vitest";
import {
  hostDetached,
  hostReattachDetached,
  hostRowText,
  type HostRowState,
  type HostStatus,
} from "./host";

describe("hostRowText", () => {
  it("shows running shells when the host is running", () => {
    const status: HostStatus = {
      enabled: true,
      running: true,
      version: "1.2.3",
      instance: null,
      shells: 2,
      reason: null,
    };
    const state: HostRowState = { kind: "ok", status };
    expect(hostRowText(state)).toBe("2 running · v1.2.3");
  });

  it("shows the reason when the host is stopped", () => {
    const status: HostStatus = {
      enabled: true,
      running: false,
      version: null,
      instance: null,
      shells: 0,
      reason: "host not started",
    };
    const state: HostRowState = { kind: "ok", status };
    expect(hostRowText(state)).toBe("host not started");
  });

  it("shows 'not running' when no reason is given", () => {
    const status: HostStatus = {
      enabled: false,
      running: false,
      version: null,
      instance: null,
      shells: 0,
      reason: null,
    };
    const state: HostRowState = { kind: "ok", status };
    expect(hostRowText(state)).toBe("not running");
  });

  it("shows the error message when reading status fails", () => {
    const state: HostRowState = { kind: "error", message: "boom" };
    expect(hostRowText(state)).toBe("couldn't read status: boom");
  });

  it("shows nothing while loading", () => {
    const state: HostRowState = { kind: "loading" };
    expect(hostRowText(state)).toBe("");
  });
});

it("does not request the desktop detached shell list from a browser session", async () => {
  const list = vi.spyOn(commands, "hostDetached").mockResolvedValue([]);
  try {
    setRemoteContext({
      session: { id: "browser", label: "remote" },
      grant: { input: true, tabs: true, app: true },
      documentNonce: "a".repeat(32),
    });
    await expect(hostDetached()).resolves.toEqual([]);
    expect(list).not.toHaveBeenCalled();
    setRemoteContext(null);
    await hostDetached();
    expect(list).toHaveBeenCalledOnce();
  } finally {
    setRemoteContext(null);
    list.mockRestore();
  }
});

describe("hostReattachDetached", () => {
  const shell = {
    id: 7,
    cwd: "/work",
    title: "claude",
    agent: "claude",
    startedMs: 1_700_000_000_000,
    activity: "running" as const,
    instance: "host-a",
  };

  it("rejects shells already reattached or in flight without calling the host twice", async () => {
    const reattach = vi
      .spyOn(commands, "hostReattachDetached")
      .mockResolvedValue(42);
    try {
      const first = hostReattachDetached({ ...shell, id: 71 });
      const second = hostReattachDetached({ ...shell, id: 71 });
      await expect(first).resolves.toBe(42);
      await expect(second).resolves.toBe(42);
      await expect(hostReattachDetached({ ...shell, id: 71 })).resolves.toBe(
        42,
      );
      expect(reattach).toHaveBeenCalledOnce();
      expect(reattach).toHaveBeenCalledWith(
        71,
        shell.startedMs,
        "host-a",
      );
    } finally {
      reattach.mockRestore();
    }
  });

  it("keeps a failed reattach retryable", async () => {
    const reattach = vi
      .spyOn(commands, "hostReattachDetached")
      .mockRejectedValueOnce(new Error("gone"))
      .mockResolvedValueOnce(9);
    try {
      await expect(
        hostReattachDetached({ ...shell, id: 72 }),
      ).rejects.toThrow("gone");
      await expect(hostReattachDetached({ ...shell, id: 72 })).resolves.toBe(
        9,
      );
      expect(reattach).toHaveBeenCalledTimes(2);
    } finally {
      reattach.mockRestore();
    }
  });

  it("refuses malformed identities and browser sessions before calling the host", async () => {
    const reattach = vi
      .spyOn(commands, "hostReattachDetached")
      .mockResolvedValue(1);
    try {
      await expect(
        hostReattachDetached({ ...shell, id: 73, instance: "" }),
      ).rejects.toThrow("invalid detached shell identity");
      await expect(
        hostReattachDetached({ ...shell, id: 73, startedMs: -1 }),
      ).rejects.toThrow("invalid detached shell identity");
      setRemoteContext({
        session: { id: "browser", label: "remote" },
        grant: { input: true, tabs: true, app: true },
        documentNonce: "b".repeat(32),
      });
      await expect(
        hostReattachDetached({ ...shell, id: 74 }),
      ).rejects.toThrow("desktop window");
      expect(reattach).not.toHaveBeenCalled();
    } finally {
      setRemoteContext(null);
      reattach.mockRestore();
    }
  });
});
