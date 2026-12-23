import type { Grant_Deserialize } from "@/core/bindings";
import { errorMessage } from "@/core/errorMessage";
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import {
  type DeviceInventoryEntry,
  type OrchestrationGrant,
  orchestrationActions,
  remoteDeviceSetSpaces,
  remoteDevicesInventory,
  setOrchestrationGrant,
} from "./nativeAdmin";

const cliDecisionsHint =
  "Allows approving or denying CLI tool requests in this Space";
const appControlHint =
  "App gives full control of this computer: it turns on Type and Tabs too.";
const actionLabel = (action: keyof OrchestrationGrant) =>
  action === "cliDecisions"
    ? "CLI decisions"
    : action === "usageRead"
      ? "Usage read"
      : action === "usageQuota"
        ? "Usage quota"
        : action;

/** The device list shown in the remote access pill and in browser settings. */
export function DeviceList(props: {
  bridge: {
    invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  };
  /** Native workspace spaces, for per-device assignment. */
  spaces?: readonly { id: string; name: string }[];
  /** The browser's own device id: its row says This device and has no controls. */
  selfDeviceId?: string | null;
  /** Optional reactive key that reloads the list when it changes. */
  refreshOn?: () => unknown;
}) {
  const [devices, setDevices] = createSignal<DeviceInventoryEntry[]>([]);
  const [deviceError, setDeviceError] = createSignal<string | null>(null);
  const [grantTarget, setGrantTarget] = createSignal<{
    device: string;
    space: string;
  } | null>(null);
  const [savingGrant, setSavingGrant] = createSignal(false);

  const refreshDevices = async () => {
    try {
      const next = await remoteDevicesInventory();
      setDevices(Array.isArray(next) ? next : []);
      setDeviceError(null);
    } catch (err) {
      setDeviceError(errorMessage(err));
    }
  };

  void refreshDevices();
  const timer = setInterval(() => void refreshDevices(), 10000);
  onCleanup(() => clearInterval(timer));
  let seenRefresh: unknown;
  let firstRefresh = true;
  createEffect(
    () => props.refreshOn?.(),
    (key) => {
      if (firstRefresh) {
        firstRefresh = false;
        seenRefresh = key;
        return;
      }
      if (key !== seenRefresh) {
        seenRefresh = key;
        void refreshDevices();
      }
    },
  );

  const reloadAfterError = async (err: unknown) => {
    const message = errorMessage(err);
    await refreshDevices();
    setDeviceError(message);
  };

  const ownDevice = (device: DeviceInventoryEntry) =>
    props.selfDeviceId != null && device.id === props.selfDeviceId;

  const updateGrant = async (
    device: DeviceInventoryEntry,
    key: "input" | "tabs" | "app",
    value: boolean,
  ) => {
    setDeviceError(null);
    try {
      const grant: Grant_Deserialize = { ...device.grant, [key]: value };
      if (key === "app" && value) {
        grant.input = true;
        grant.tabs = true;
      } else if (key !== "app" && !value && device.grant.app) {
        grant.app = false;
      }
      await props.bridge.invoke("remote_device_update", {
        id: device.id,
        expectedEpoch: device.grantEpoch,
        grant,
      });
      await refreshDevices();
    } catch (err) {
      const message = errorMessage(err);
      // A concurrent change bumped the epoch; refetch before retrying.
      if (message.includes("stale_epoch")) {
        await refreshDevices();
        setDeviceError("Device changed, try again");
      } else {
        await reloadAfterError(message);
      }
    }
  };

  const setAction = async (
    device: DeviceInventoryEntry,
    spaceId: string,
    action: (typeof orchestrationActions)[number],
    checked: boolean,
  ) => {
    if (savingGrant()) return;
    setSavingGrant(true);
    try {
      await setOrchestrationGrant(device, spaceId, action, checked);
      await refreshDevices();
    } catch (err) {
      await reloadAfterError(err);
    } finally {
      setSavingGrant(false);
    }
  };

  const setSpaces = async (
    device: DeviceInventoryEntry,
    spaceId: string,
    checked: boolean,
  ) => {
    setDeviceError(null);
    const next = checked
      ? [...new Set([...device.spaceIds, spaceId])]
      : device.spaceIds.filter((id) => id !== spaceId);
    try {
      await remoteDeviceSetSpaces(device.id, device.grantEpoch, next);
      await refreshDevices();
    } catch (err) {
      const message = errorMessage(err);
      // A concurrent assignment bumped the epoch; refetch before retrying.
      if (message.includes("stale_epoch")) {
        await refreshDevices();
        setDeviceError("Device changed, try again");
      } else {
        await reloadAfterError(message);
      }
    }
  };

  const revoke = async (device: DeviceInventoryEntry) => {
    if (
      typeof window !== "undefined" &&
      !window.confirm(`Revoke ${device.name || device.id}?`)
    )
      return;
    setDeviceError(null);
    try {
      await props.bridge.invoke("remote_device_revoke", { id: device.id });
      await refreshDevices();
    } catch (err) {
      await reloadAfterError(err);
    }
  };

  return (
    <div class="mt-3 border-t border-border/60 pt-2">
      <div class="text-xs font-medium">Devices</div>
      <Show when={deviceError()}>
        {(e) => (
          <p role="alert" class="mt-1 text-xs text-destructive">
            {e()}
          </p>
        )}
      </Show>
      <Show
        when={devices().length > 0}
        fallback={
          <p class="mt-1 text-xs text-muted-foreground">No paired devices.</p>
        }
      >
        <ul class="mt-1 flex flex-col gap-2">
          <For each={devices()}>
            {(device) => (
              <li class="rounded border border-border/60 p-2 text-xs">
                <div class="flex items-center justify-between gap-2">
                  <span class="min-w-0 truncate font-medium">
                    {ownDevice(device)
                      ? "This device"
                      : device.name || device.id}
                  </span>
                  <Show when={!ownDevice(device)}>
                    <button
                      type="button"
                      onClick={() => void revoke(device)}
                      class="shrink-0 rounded border border-destructive/40 px-1.5 py-0.5 text-[11px] text-destructive hover:bg-destructive/10"
                    >
                      Revoke
                    </button>
                  </Show>
                </div>
                <div class="mt-1 text-muted-foreground">
                  Last seen{" "}
                  {device.lastSeen > 0
                    ? new Date(device.lastSeen * 1000).toLocaleString()
                    : "never"}
                </div>
                <Show when={!ownDevice(device)}>
                  <div class="mt-1 flex gap-3">
                    <For each={["input", "tabs", "app"] as const}>
                      {(key) => (
                        <label class="flex items-center gap-1">
                          <input
                            type="checkbox"
                            checked={device.grant[key]}
                            aria-label={`${device.name || device.id} ${key}`}
                            onChange={(e) =>
                              void updateGrant(
                                device,
                                key,
                                e.currentTarget.checked,
                              )
                            }
                          />
                          <span>{key}</span>
                        </label>
                      )}
                    </For>
                    <span class="text-muted-foreground">{appControlHint}</span>
                  </div>
                  <Show when={(props.spaces ?? []).length > 0}>
                    <div class="mt-2">
                      <div class="text-muted-foreground">Spaces</div>
                      <div class="mt-1 flex flex-col gap-0.5">
                        <For each={props.spaces ?? []}>
                          {(space) => (
                            <div>
                              <label class="flex items-center gap-1">
                                <input
                                  type="checkbox"
                                  checked={device.spaceIds.includes(space.id)}
                                  aria-label={`${device.name || device.id} space ${space.name}`}
                                  onChange={(e) =>
                                    void setSpaces(
                                      device,
                                      space.id,
                                      e.currentTarget.checked,
                                    )
                                  }
                                />
                                <span class="truncate">{space.name}</span>
                              </label>
                              <Show
                                when={
                                  device.grant.app &&
                                  device.spaceIds.includes(space.id)
                                }
                              >
                                <button
                                  type="button"
                                  class="ml-4 text-xs text-muted-foreground hover:text-foreground"
                                  aria-label={`Orchestration permissions for ${device.name || device.id} in ${space.name}`}
                                  aria-expanded={
                                    grantTarget()?.device === device.id &&
                                    grantTarget()?.space === space.id
                                      ? "true"
                                      : "false"
                                  }
                                  onClick={() =>
                                    setGrantTarget((prev) =>
                                      prev?.device === device.id &&
                                      prev.space === space.id
                                        ? null
                                        : {
                                            device: device.id,
                                            space: space.id,
                                          },
                                    )
                                  }
                                >
                                  Orchestration permissions
                                </button>
                                <Show
                                  when={
                                    grantTarget()?.device === device.id &&
                                    grantTarget()?.space === space.id
                                  }
                                >
                                  <fieldset
                                    class="ml-4 grid grid-cols-2 gap-1 py-1"
                                    disabled={savingGrant()}
                                  >
                                    <For each={orchestrationActions}>
                                      {(action) => (
                                        <label
                                          class="flex items-center gap-1"
                                          title={
                                            action === "cliDecisions"
                                              ? cliDecisionsHint
                                              : undefined
                                          }
                                        >
                                          <input
                                            type="checkbox"
                                            checked={
                                              device.orchestration?.[
                                                space.id
                                              ]?.[action] === true
                                            }
                                            aria-label={`${device.name || device.id} ${space.name} ${actionLabel(action)}`}
                                            onChange={(e) => {
                                              const checked =
                                                e.currentTarget.checked;
                                              e.currentTarget.checked =
                                                device.orchestration?.[
                                                  space.id
                                                ]?.[action] === true;
                                              void setAction(
                                                device,
                                                space.id,
                                                action,
                                                checked,
                                              );
                                            }}
                                          />
                                          {actionLabel(action)}
                                        </label>
                                      )}
                                    </For>
                                  </fieldset>
                                </Show>
                              </Show>
                            </div>
                          )}
                        </For>
                      </div>
                    </div>
                  </Show>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  );
}
