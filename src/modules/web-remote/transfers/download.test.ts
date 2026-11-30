import { describe, expect, it } from "vitest";
import { downloadHref } from "./download";

describe("downloadHref", () => {
  it("keeps the name in the URL, encoded", () => {
    expect(downloadHref("abc123", "Laporan Q3 — final.pdf")).toBe(
      "/api/app/download/abc123/Laporan%20Q3%20%E2%80%94%20final.pdf",
    );
  });

  it("encodes a name that would otherwise change the path", () => {
    expect(downloadHref("abc", "a/b#c?.zip")).toBe(
      "/api/app/download/abc/a%2Fb%23c%3F.zip",
    );
  });

  it("encodes the token too", () => {
    expect(downloadHref("a/b", "x")).toBe("/api/app/download/a%2Fb/x");
  });
});
