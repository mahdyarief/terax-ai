export const VERSION_FILES: Record<
  "package" | "tauri" | "cargo" | "agent" | "wix",
  string
>;

export type ReleaseVersions = {
  package: string;
  tauri: string;
  cargo: string;
  agent: string;
  wix: string;
};

export function tagVersion(tag: string): string;
export function wixVersion(version: string): string;
export function readVersions(root: string): ReleaseVersions;
export function checkVersions(tag: string, versions: ReleaseVersions): string[];
