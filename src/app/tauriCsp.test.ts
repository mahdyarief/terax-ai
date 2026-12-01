import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("desktop CSP", () => {
  // Tauri adds a nonce to style-src when index.html has an inline <style>, and
  // a nonce makes browsers ignore 'unsafe-inline'. CodeMirror and Mermaid then
  // lose their injected styles: the editor cannot scroll and diagrams are huge.
  it("keeps 'unsafe-inline' styles working next to the inline boot style", () => {
    const html = readFileSync("index.html", "utf8");
    const { security } = JSON.parse(
      readFileSync("src-tauri/tauri.conf.json", "utf8"),
    ).app;
    expect(security.csp).toMatch(/style-src [^;]*'unsafe-inline'/);
    if (/<style[\s>]/.test(html)) {
      expect(security.dangerousDisableAssetCspModification).toContain(
        "style-src",
      );
    }
  });
});
