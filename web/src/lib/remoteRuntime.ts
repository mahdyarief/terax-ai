export function isRemoteRuntime(): boolean {
  return Boolean(
    (globalThis as { __TERAX_REMOTE__?: boolean }).__TERAX_REMOTE__,
  );
}
