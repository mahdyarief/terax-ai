#!/usr/bin/env node
// Fails a dy release when the pushed tag and the versions the installers are
// built from disagree. `node scripts/check-release-version.mjs v0.9.9-dy`.
//
// The wix version cannot carry the "-dy" suffix (an MSI version is numeric
// only), so it is compared with the suffix dropped.

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Where each version is written, keyed by a short name. */
export const VERSION_FILES = {
  package: "package.json",
  tauri: "src-tauri/tauri.conf.json",
  cargo: "src-tauri/Cargo.toml",
  agent: "src-tauri/crates/terax-agent/Cargo.toml",
  wix: "src-tauri/tauri.windows.conf.json",
};

/** The tag without its leading `v`: `v0.9.9-dy` -> `0.9.9-dy`. */
export function tagVersion(tag) {
  return tag.trim().replace(/^v/, "");
}

/** The version an MSI can hold: `0.9.9-dy` -> `0.9.9`. */
export function wixVersion(version) {
  return version.replace(/-.*$/, "");
}

/** `[package] version` of a Cargo.toml, not a dependency's. */
function tomlPackageVersion(source) {
  const section = source
    .split(/^\[/m)
    .find((part) => part.startsWith("package]"));
  const match = section?.match(/^version\s*=\s*"([^"]+)"/m);
  if (!match) throw new Error("no version in the [package] section");
  return match[1];
}

function jsonVersion(source) {
  return JSON.parse(source).version;
}

function wixConfVersion(source) {
  return JSON.parse(source).bundle?.windows?.wix?.version;
}

const READERS = {
  package: jsonVersion,
  tauri: jsonVersion,
  cargo: tomlPackageVersion,
  agent: tomlPackageVersion,
  wix: wixConfVersion,
};

/** Reads every version below `root`. */
export function readVersions(root) {
  const versions = {};
  for (const [key, file] of Object.entries(VERSION_FILES)) {
    versions[key] = READERS[key](readFileSync(path.join(root, file), "utf8"));
  }
  return versions;
}

/** Every disagreement between `tag` and `versions`, one line each; empty when they agree. */
export function checkVersions(tag, versions) {
  const expected = tagVersion(tag);
  const problems = [];
  for (const key of ["package", "tauri", "cargo", "agent"]) {
    if (versions[key] !== expected) {
      problems.push(
        `${VERSION_FILES[key]}: version ${versions[key]} does not match tag ${expected}`,
      );
    }
  }
  const wix = wixVersion(expected);
  if (versions.wix !== wix) {
    problems.push(
      `${VERSION_FILES.wix}: wix version ${versions.wix} does not match tag ${wix} (the "-dy" suffix is dropped)`,
    );
  }
  return problems;
}

function main(argv) {
  const tag = argv[2];
  if (!tag) {
    console.error("usage: node scripts/check-release-version.mjs <tag>");
    return 2;
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const versions = readVersions(root);
  const problems = checkVersions(tag, versions);
  if (problems.length > 0) {
    console.error(`Release tag ${tag} does not match the versions:`);
    for (const problem of problems) console.error(`  - ${problem}`);
    return 1;
  }
  console.log(`Release tag ${tag} matches every version`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  process.exitCode = main(process.argv);
}
