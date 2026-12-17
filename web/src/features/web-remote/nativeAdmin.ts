import { invoke } from "@tauri-apps/api/core";

export type DeviceInventoryEntry = {
  id: string;
  name: string;
  lastSeen: number;
  grant: { input: boolean; tabs: boolean; app: boolean };
  grantEpoch: number;
  spaceIds: string[];
};

export type Assignment = { id: string; grantEpoch: number; spaceIds: string[] };

/** The only place that names the two owner-only raw commands (§4.2). */
export const remoteDevicesInventory = () =>
  invoke<DeviceInventoryEntry[]>("remote_devices_inventory");

export const remoteDeviceSetSpaces = (
  id: string,
  expectedEpoch: number,
  spaceIds: string[],
) =>
  invoke<Assignment>("remote_device_set_spaces", {
    id,
    expectedEpoch,
    spaceIds,
  });

/** Raw, native-only folder picker (§9.1); not in bindings.ts. */
export const workspacePickFolder = (defaultPath: string | null) =>
  invoke<string | null>("workspace_pick_folder", { defaultPath });
