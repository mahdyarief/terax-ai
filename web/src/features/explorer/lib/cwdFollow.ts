// Row 90: explorer follows terminal `cd` only inside the space root.
// Pure rule, ported from React useWorkspaceCwd isWithinRoot, hardened:
// prefix-only siblings (/root2 vs /root) and missing/stale input never follow.

function normalize(path: string): string {
  const slashed = path.replace(/\\/g, "/");
  const trimmed = slashed.length > 1 ? slashed.replace(/\/+$/, "") : slashed;
  return /^[a-z]:/i.test(trimmed) ? trimmed.toLowerCase() : trimmed;
}

export function isWithinRoot(path: string | null | undefined, root: string | null | undefined): boolean {
  if (!path || !root) return false;
  const p = normalize(path);
  const r = normalize(root);
  if (!p || !r) return false;
  if (p === r) return true;
  const base = r.endsWith("/") ? r : `${r}/`;
  return p.startsWith(base);
}

/**
 * The folder the explorer should show. `cwd` is the ACTIVE pane's terminal
 * cwd only (caller must not pass another pane/tab). Caller additionally
 * requires: same workspace, and (for canonical/symlink checks) that the
 * backend admitted it. A committed root change therefore only affects
 * future terminals / this derivation, never an existing shell's cwd.
 * Pinned roots: when `pinned` is set, the pinned root wins over cwd-follow.
 */
export function explorerViewRoot(args: {
  cwd: string | null | undefined;
  root: string | null | undefined;
  pinned?: string | null;
  sameWorkspace?: boolean;
}): string | null {
  const { cwd, root, pinned } = args;
  if (pinned) return pinned;
  if (!root) return null;
  if (args.sameWorkspace === false) return root;
  return cwd && isWithinRoot(cwd, root) ? cwd : root;
}

export function normalizeForCompare(path: string): string {
  return normalize(path);
}
