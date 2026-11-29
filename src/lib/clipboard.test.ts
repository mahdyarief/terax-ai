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
  it("uses the Clipboard API where the page has it", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    fakeDocument();
    await writeClipboardText("/home/dy/a.txt");
    expect(writeText).toHaveBeenCalledWith("/home/dy/a.txt");
  });

  it("copies through a copy event without it, leaving no listener behind", async () => {
    vi.stubGlobal("navigator", {});
    const { copied, listeners } = fakeDocument();
    await writeClipboardText("src/app/App.tsx");
    expect(copied).toEqual(["src/app/App.tsx"]);
    expect(listeners.size).toBe(0);
  });

  it("falls back to the copy command when the Clipboard API refuses", async () => {
    vi.stubGlobal("navigator", {
      clipboard: { writeText: vi.fn(async () => Promise.reject(new Error("Document is not focused"))) },
    });
    const { copied } = fakeDocument();
    await writeClipboardText("x");
    expect(copied).toEqual(["x"]);
  });

  it("says so when nothing could copy", async () => {
    vi.stubGlobal("navigator", {});
    fakeDocument(false);
    await expect(writeClipboardText("x")).rejects.toThrow("Clipboard is unavailable");
  });
});
