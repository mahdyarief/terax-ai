import { isRemoteWindowLabel } from "./windows";

/**
 * Where a space is open, as the end of "<space> is open …": a browser session's window
 * is `remote-<device id>`, so it is named after its paired device.
 */
export function describeSpaceHost(
  host: string,
  devices: readonly { id: string; name: string }[],
): string {
  if (host === "main") return "in the host's main window";
  if (isRemoteWindowLabel(host)) {
    const device = devices.find((d) => `remote-${d.id}` === host);
    return `on ${device ? device.name : "another device"}`;
  }
  return "in a focus window";
}
