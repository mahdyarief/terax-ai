import { describe, expect, it } from "vitest";
import { loopbackPreviewOrigin, remoteProxyUrl } from "./previewUrl";

describe("loopbackPreviewOrigin", () => {
  it.each([
    ["http://localhost:5173/login", "http://localhost:5173"],
    ["https://app.localhost/auth", "https://app.localhost"],
    ["http://localhost.:3000", "http://localhost.:3000"],
    ["http://127.0.0.1:8080", "http://127.0.0.1:8080"],
    ["http://127.0.0.42:8080", "http://127.0.0.42:8080"],
    ["http://127.1:8080", "http://127.0.0.1:8080"],
    ["http://0.0.0.0:4173", "http://0.0.0.0:4173"],
    ["http://[::1]:3000", "http://[::1]:3000"],
  ])("returns the origin for %s", (url, origin) => {
    expect(loopbackPreviewOrigin(url)).toBe(origin);
  });

  it.each([
    "https://example.com",
    "http://192.168.1.10:3000",
    "ftp://localhost/file",
    "javascript:alert(1)",
    "not a url",
    "",
  ])("rejects non-loopback or unusable URL %s", (url) => {
    expect(loopbackPreviewOrigin(url)).toBeNull();
  });
});

it.each([
  "http://asset.localhost/C:/repo/demo.html",
  "https://tauri.localhost",
  "http://ipc.localhost",
  "http://terax-pty.localhost",
])("never treats application protocol %s as a dev server", (url) => {
  expect(loopbackPreviewOrigin(url)).toBeNull();
});

describe("remoteProxyUrl", () => {
  const runtime = globalThis as { __TERAX_REMOTE__?: boolean };
  const withRemote = (fn: () => void) => {
    runtime.__TERAX_REMOTE__ = true;
    try {
      fn();
    } finally {
      delete runtime.__TERAX_REMOTE__;
    }
  };

  it("sends a live server page in /app through the host's proxy", () => {
    withRemote(() => {
      expect(remoteProxyUrl("http://localhost:5501/docs/a.html?x=1#top")).toBe(
        "/proxy/5501/docs/a.html?x=1#top",
      );
      expect(remoteProxyUrl("http://127.0.0.1:5173/")).toBe("/proxy/5173/");
    });
  });

  it("leaves other addresses, and every address on the desktop, alone", () => {
    withRemote(() => {
      expect(remoteProxyUrl("https://example.com/")).toBe(
        "https://example.com/",
      );
      expect(remoteProxyUrl("/proxy/5501/")).toBe("/proxy/5501/");
    });
    expect(remoteProxyUrl("http://localhost:5501/")).toBe(
      "http://localhost:5501/",
    );
  });
});
