import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({}) }));

const { windowTitle, WEB_APP_TITLE } = await import("./useWindowTitle");

describe("windowTitle", () => {
  it("names a browser tab on /app after the app, not the folder", () => {
    expect(windowTitle("code", "src", true)).toBe(WEB_APP_TITLE);
    expect(windowTitle("", "", true)).toBe("Terax Web-App");
  });

  it("keeps the folder title in the desktop app", () => {
    expect(windowTitle("terax-ai", "src", false)).toBe("terax-ai — src");
    expect(windowTitle("code", "code", false)).toBe("code");
    expect(windowTitle("", "", false)).toBe("Terax");
  });
});
