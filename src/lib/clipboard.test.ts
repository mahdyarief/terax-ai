import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => false }));

const { writeClipboardText } = await import("./clipboard");

type Listener = (event: { clipboardData: { setData: (t: string, v: string) => void }; preventDefault: () => void }) => void;

/** A page without the async Clipboard API (plain-HTTP /app). */
function fakeDocument(fireCopy = true) {
  const listeners = new Set<Listener>();
  const copied: string[] = [];
  const doc = {
    addEventListener: (_: string, fn: Listener) => listeners.add(fn),
    removeEventListener: (_: string, fn: Listener) => listeners.delete(fn),
    execCommand: vi.fn(() => {
      if (!fireCopy) return false;
      for (const fn of listeners)
        fn({ clipboardData: { setData: (_t, v) => copied.push(v) }, preventDefault: () => {} });
      return true;
    }),
    createElement: () => ({ style: {}, select: () => {} }),
    body: { appendChild: () => {}, removeChild: () => {} },
  };
  vi.stubGlobal("document", doc);
  return { doc, copied, listeners };
}

afterEach(() => vi.unstubAllGlobals());

describe("writeClipboardText", () => {
  it("copies through the copy command when the page allows it", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const { copied } = fakeDocument();
    await writeClipboardText("/home/dy/a.txt");
    expect(copied).toEqual(["/home/dy/a.txt"]);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("copies through a copy event without the Clipboard API, leaving no listener behind", async () => {
    vi.stubGlobal("navigator", {});
    const { copied, listeners } = fakeDocument();
    await writeClipboardText("src/app/App.tsx");
    expect(copied).toEqual(["src/app/App.tsx"]);
    expect(listeners.size).toBe(0);
  });

  it("falls back to the Clipboard API when the copy command is refused", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    fakeDocument(false);
    await writeClipboardText("x");
    expect(writeText).toHaveBeenCalledWith("x");
  });

  it("does not treat a copy event without clipboardData as a successful copy", async () => {
    vi.stubGlobal("navigator", {});
    const listeners = new Set<Listener>();
    let calls = 0;
    const doc = {
      addEventListener: (_: string, fn: Listener) => listeners.add(fn),
      removeEventListener: (_: string, fn: Listener) => listeners.delete(fn),
      execCommand: vi.fn(() => {
        calls += 1;
        if (calls > 1) return false;
        for (const fn of listeners)
          fn({ clipboardData: null as never, preventDefault: () => {} });
        return true;
      }),
      createElement: () => ({ style: {}, select: () => {} }),
      body: { appendChild: () => {}, removeChild: () => {} },
    };
    vi.stubGlobal("document", doc);

    await expect(writeClipboardText("selection")).rejects.toThrow(
      "Clipboard is unavailable",
    );
    expect(doc.execCommand).toHaveBeenCalledTimes(2);
  });

  it("says so when nothing could copy", async () => {
    vi.stubGlobal("navigator", {});
    fakeDocument(false);
    await expect(writeClipboardText("x")).rejects.toThrow("Clipboard is unavailable");
  });
});
