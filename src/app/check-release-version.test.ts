import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  checkVersions,
  type ReleaseVersions,
  readVersions,
  VERSION_FILES,
} from "../../scripts/check-release-version.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));

const matching = (): ReleaseVersions => ({
  package: "1.0.0-dy",
  tauri: "1.0.0-dy",
  cargo: "1.0.0-dy",
  agent: "1.0.0-dy",
  wix: "1.0.0",
});

describe("check release version", () => {
  it("accepts a tag that matches every file", () => {
    expect(checkVersions("v1.0.0-dy", matching())).toEqual([]);
  });

  for (const file of ["package", "tauri", "cargo", "agent"] as const) {
    it(`rejects a tag that disagrees with ${file}`, () => {
      const versions = { ...matching(), [file]: "0.9.9-dy" };
      const problems = checkVersions("v1.0.0-dy", versions);
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain(VERSION_FILES[file]);
    });
  }

  it("compares the wix version without the dy suffix", () => {
    expect(checkVersions("v1.0.0-dy", matching())).toEqual([]);
    const problems = checkVersions("v1.0.0-dy", {
      ...matching(),
      wix: "1.0.0-dy",
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("wix");
  });

  it("reads the repository's own versions, which match its version", () => {
    const versions = readVersions(root);
    expect(checkVersions(`v${versions.package}`, versions)).toEqual([]);
  });
});
