import { relayDeviceId } from "./windows";

/**
 * Where a space is open, as the end of "<space> is open …": a browser tab's
 * window is `remote-<device id>-<tab>`, so it is named after its paired
 * device, or as another tab when that is this page's own device.
 */
export function describeSpaceHost(
  host: string,
  devices: readonly { id: string; name: string }[],
  windowLabel = "",
): string {
  if (host === "main") return "in the host's main window";
  const deviceId = relayDeviceId(host);
  if (deviceId) {
    if (deviceId === relayDeviceId(windowLabel)) {
      return "in another tab on this browser";
    }
    const device = devices.find((d) => d.id === deviceId);
    return `on ${device ? device.name : "another device"}`;
  }
  return "in a focus window";
}
