import { describe, expect, it, vi } from "vitest";
import { render } from "@solidjs/web";
import { ModeSwitcher, monitorHref } from "../ModeSwitcher";
import { otherWindowTabs } from "../DesktopTabsPanel";
import { normalizeRemoteOptions, readRemoteOptions, writeRemoteOptions } from "../lastOptions";
import { readOtherHosts, addOtherHost, normalizeHostOrigin } from "../otherHosts";
import { formatBytes, formatTransfer } from "../transfers/format";
import { planFromFiles } from "../transfers/uploadPlan";
import { uploadFile } from "../transfers/upload";
import { downloadFile } from "../transfers/download";
import type { TabSnapshot } from "@/web/tabs";

describe("ModeSwitcher + monitor href", () => {
  it("monitor return is /monitor", () => {
    expect(monitorHref()).toBe("/monitor");
  });
  it("renders both modes and reports changes", () => {
    const onModeChange = vi.fn();
    const host = document.createElement("div");
    render(() => <ModeSwitcher mode="monitor" onModeChange={onModeChange} isCoarsePointer />, host);
    const buttons = host.querySelectorAll("button");
    expect(buttons).toHaveLength(2);
    buttons[0]!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onModeChange).toHaveBeenCalledWith("desktop");
  });
});

describe("otherWindowTabs", () => {
  it("excludes own window", () => {
    const snapshot = {
      version: 1,
      tabs: [
        { window: "main", id: 1, title: "a", kind: "terminal" },
        { window: "remote-0", id: 2, title: "b", kind: "terminal" },
      ],
    } as unknown as TabSnapshot;
    const entries = otherWindowTabs(snapshot, "remote-0");
    expect(entries.map((e) => e.tab.title)).toEqual(["a"]);
    expect(otherWindowTabs(null, "x")).toEqual([]);
  });
});

describe("lastOptions / otherHosts storage helpers", () => {
  it("round-trips remote options in injected storage", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
    };
    writeRemoteOptions({ bind: "tailscale", port: 8443, allowPlainLan: false, https: true }, storage as unknown as Storage);
    expect(readRemoteOptions(storage as unknown as Storage).bind).toBe("tailscale");
    expect(normalizeRemoteOptions({ bind: "bogus" }).bind).toBe("loopback");
  });
  it("other hosts normalize and dedupe", () => {
    expect(normalizeHostOrigin("https://127.0.0.1:5173/")).toBe("https://127.0.0.1:5173");
    expect(normalizeHostOrigin("http://127.0.0.1:5173/")).toBeNull();
    expect(normalizeHostOrigin("not a url")).toBeNull();
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    } as unknown as Storage;
    const added = addOtherHost([], "https://a.local:9000", "A", "https://localhost");
    expect(added.ok).toBe(true);
    if (added.ok) expect(added.hosts[0]?.label).toBe("A");
    expect(readOtherHosts(storage)).toEqual([]);
  });
});

describe("transfers (session-scoped)", () => {
  it("formats sizes", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1536)).toContain("1.5");
    const text = formatTransfer({ done: 50, total: 100, startedAt: 0, now: 1000 });
    expect(text).toContain("50");
  });
  it("plans uploads and rejects nothing small", () => {
    const plan = planFromFiles([new File(["x"], "a.txt")]);
    expect(plan.files).toHaveLength(1);
  });
  it("upload uses the caller session and download proves revocation surfaces", async () => {
    const fetchFn = vi.fn(async () =>
      ({ ok: true, status: 200, json: async () => ({}), blob: async () => new Blob(["x"]) }) as Response,
    ) as unknown as typeof fetch;
    await uploadFile(4, new File(["hi"], "x.txt"), "sess-1", fetchFn);
    const calls = (fetchFn as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    expect(String(calls[0]![0])).toContain("session=sess-1");
    const denied = vi.fn(async () =>
      ({ ok: false, status: 401, blob: async () => new Blob([]) }) as Response,
    ) as unknown as typeof fetch;
    await expect(downloadFile("f.txt", "sess-1", denied)).rejects.toThrow("401");
  });
});

describe("feature modules import no native APIs", () => {
  it("DesktopTabsPanel takes injected bridges", async () => {
    const { readFileSync } = await import("node:fs");
    const panel = readFileSync("web/src/features/web-remote/DesktopTabsPanel.tsx", "utf8");
    expect(panel).not.toContain("@tauri-apps");
    expect(panel).not.toContain("from \"@/core/bindings\"");
  });
});
