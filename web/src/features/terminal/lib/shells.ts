import { commands, type ShellInfo } from "@/core/commands";

export type { ShellInfo };

let cached: Promise<ShellInfo[]> | null = null;

/** The installed shells, asked once per window (a failure asks again). */
export function listShells(): Promise<ShellInfo[]> {
  if (!cached) {
    cached = commands.ptyListShells().catch((error: unknown) => {
      cached = null;
      throw error;
    });
  }
  return cached;
}

/** For tests: forget what was listed. */
export function resetShellsForTest(): void {
  cached = null;
}

/**
 * The shell a new tab gets without a choice: the setting's, or, on Auto,
 * the first listed (the list is in the order Auto tries them on Windows).
 */
export function defaultShellPath(
  shells: readonly ShellInfo[],
  setting: string,
): string | null {
  if (setting && shells.some((s) => s.path === setting)) return setting;
  return shells[0]?.path ?? null;
}
