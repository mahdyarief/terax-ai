import { Icon } from "@/ui/Icon";
import { Wifi01Icon, WifiOff01Icon } from "@hugeicons/core-free-icons";
import { createSignal, For, onCleanup, Show } from "solid-js";
import { errorMessage } from "@/core/errorMessage";
import type {
  Grant_Deserialize,
  PairingInfo,
  RemoteBind,
} from "@/core/bindings";
import {
  remoteDeviceSetSpaces,
  orchestrationActions,
  setOrchestrationGrant,
  remoteDevicesInventory,
  type DeviceInventoryEntry,
  type OrchestrationGrant,
} from "./nativeAdmin";

const cliDecisionsHint = "Allows approving or denying CLI tool requests in this Space";
const actionLabel = (action: keyof OrchestrationGrant) =>
  action === "cliDecisions"
    ? "CLI decisions"
    : action === "usageRead"
      ? "Usage read"
      : action === "usageQuota"
        ? "Usage quota"
        : action;
import { readRemoteOptions } from "./lastOptions";

/** Wire shape of remote_access_status / _start (see lastOptions). */
export type RemoteAccessInfo = {
  running: boolean;
  viewers: number;
  https?: boolean;
  urls: string[];
};

/** Everything the pill needs from the desktop shell. All calls go through
 *  the injected `invoke`; this module imports no Tauri API directly, so the
 *  public monitor graph stays free of native APIs. */
export type RemoteAccessBridge = {
  invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  listen(onInfo: (info: RemoteAccessInfo) => void): Promise<() => void>;
  openSettings(): void;
};


/**
 * Header pill for remote access. Ported from React RemoteAccessPill.
 */
export function RemoteAccessPill(props: {
  bridge: RemoteAccessBridge;
  bind?: RemoteBind;
  port?: number;
  allowPlainLan?: boolean;
  https?: boolean;
  /** Native workspace spaces, for per-device assignment. */
  spaces?: readonly { id: string; name: string }[];
}) {
  const [info, setInfo] = createSignal<RemoteAccessInfo | null>(null);
  const [open, setOpen] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [pairing, setPairing] = createSignal<{ info: PairingInfo; at: number } | null>(null);
  const [devices, setDevices] = createSignal<DeviceInventoryEntry[]>([]);
  const [deviceError, setDeviceError] = createSignal<string | null>(null);
  const [grantTarget, setGrantTarget] = createSignal<{ device: string; space: string } | null>(null);
  const [savingGrant, setSavingGrant] = createSignal(false);
  const copyUrl = async (url: string) => {
    try { await navigator.clipboard.writeText(url); } catch { /* clipboard unavailable */ }
  };

  const refresh = async () => {
    try {
      const next = await props.bridge.invoke<RemoteAccessInfo>("remote_access_status");
      setInfo(next);
    } catch { /* poll again later */ }
  };

  const refreshDevices = async () => {
    try {
      const next = await remoteDevicesInventory();
      setDevices(Array.isArray(next) ? next : []);
      setDeviceError(null);
    } catch (err) {
      setDeviceError(errorMessage(err));
    }
  };

  let unlisten: (() => void) | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let openTimer: ReturnType<typeof setInterval> | undefined;
  void (async () => {
    await refresh();
    try {
      unlisten = await props.bridge.listen((next) => {
        setInfo(next);
        if (open()) void refreshDevices();
      });
    } catch { /* poll covers it */ }
    timer = setInterval(() => void refresh(), 10000);
  })();
  onCleanup(() => {
    unlisten?.();
    if (timer) clearInterval(timer);
    if (openTimer) clearInterval(openTimer);
  });

  const togglePopover = () => {
    const next = !open();
    setOpen(next);
    if (next) {
      void refreshDevices();
      openTimer ??= setInterval(() => void refreshDevices(), 10000);
    } else {
      if (openTimer) clearInterval(openTimer);
        openTimer = undefined;
    }
  };

  const startOptions = () => {
    const saved = readRemoteOptions();
    return {
      bind: props.bind ?? saved.bind,
      port: props.port ?? saved.port,
      allowPlainLan: props.allowPlainLan ?? saved.allowPlainLan,
      https: props.https ?? saved.https,
    };
  };

  const startPairing = async () => {
    setError(null);
    try {
      const pair = await props.bridge.invoke<PairingInfo>("remote_pairing_start");
      setPairing({ info: pair, at: Date.now() });
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const toggle = async () => {
    const current = info();
    if (!current) return;
    setError(null);
    try {
      if (current.running) { await props.bridge.invoke("remote_access_stop"); setInfo((prev) => (prev ? { ...prev, running: false, viewers: 0 } : prev)); }
      else { await props.bridge.invoke("remote_access_start", startOptions()); await refresh(); }
    } catch (err) { setError(errorMessage(err)); }
  };

  const updateGrant = async (
    device: DeviceInventoryEntry,
    key: "input" | "tabs" | "app",
    value: boolean,
  ) => {
    setDeviceError(null);
    try {
      const grant: Grant_Deserialize = { ...device.grant, [key]: value };
      await props.bridge.invoke("remote_device_update", { id: device.id, grant });
      await refreshDevices();
    } catch (err) {
      setDeviceError(errorMessage(err));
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
      await refreshDevices();
      setDeviceError(errorMessage(err));
    } finally {
      setSavingGrant(false);
    }
  };

  const setSpaces = async (device: DeviceInventoryEntry, spaceId: string, checked: boolean) => {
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
        setDeviceError(message);
      }
    }
  };

  const revoke = async (device: DeviceInventoryEntry) => {
    if (typeof window !== "undefined" && !window.confirm(`Revoke ${device.name || device.id}?`)) return;
    setDeviceError(null);
    try {
      await props.bridge.invoke("remote_device_revoke", { id: device.id });
      await refreshDevices();
    } catch (err) {
      setDeviceError(errorMessage(err));
    }
  };

  const running = () => info()?.running ?? false;

  return (
    <div class="relative">
      <button
        type="button"
        aria-expanded={open() ? "true" : "false"}
        aria-label={running() ? "Remote access on" : "Remote access off"}
        onClick={togglePopover}
        class={`flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
          running()
            ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
            : "text-muted-foreground hover:bg-accent"
        }`}
      >
        <Icon icon={running() ? Wifi01Icon : WifiOff01Icon} size={12} strokeWidth={2} />
        Remote
        {running() && (info()?.viewers ?? 0) > 0 ? ` · ${info()?.viewers}` : ""}
      </button>
      <Show when={open()}>
        <div role="dialog" aria-label="Remote access" class="absolute right-0 bottom-full z-50 mb-2 max-h-[70vh] w-80 max-w-[calc(100vw-16px)] overflow-y-auto rounded-md border border-border bg-card p-3 shadow-md">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-medium">Remote access</span>
            <input
              type="checkbox"
              role="switch"
              checked={running()}
              aria-checked={running() ? "true" : "false"}
              aria-label="Toggle remote access"
              onChange={() => void toggle()}
            />
          </div>
          <Show when={error()}>
            <p role="alert" class="mt-2 text-xs text-destructive">{error()}</p>
          </Show>
          <Show when={running()} fallback={<p class="mt-2 text-xs text-muted-foreground">Off. Turn it on to pair a phone or browser ({startOptions().bind}).</p>}>
            <div class="mt-2 flex flex-col gap-2">
              <p class="text-xs text-muted-foreground">
                {info()?.https ? "HTTPS on." : "Tip: HTTPS lets the browser show notifications."} {startOptions().bind}.
              </p>
              <ul class="flex flex-col gap-1">
                {(info()?.urls ?? []).map((url) => (
                  <li class="flex items-center gap-2">
                    <code class="min-w-0 flex-1 truncate text-xs">{url}</code>
                    <button type="button" aria-label={`Copy ${url}`} onClick={() => void copyUrl(url)} class="shrink-0 rounded border border-border px-2 py-1 text-[11px] hover:bg-accent">
                      Copy
                    </button>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                onClick={() => void startPairing()}
                class="self-start rounded border border-border px-2 py-1 text-[11px] hover:bg-accent"
              >
                Pair a device
              </button>
              <Show when={pairing()}>
                {(p) => (
                  <div class="rounded border border-border/60 bg-muted/30 p-2 text-xs">
                    <div>Code: <code class="font-medium">{p().info.code}</code></div>
                    <div class="mt-1 break-all text-muted-foreground">{p().info.url}</div>
                    <div class="mt-1 text-muted-foreground">Expires in {pairing()!.info.expiresInSec}s</div>
                  </div>
                )}
              </Show>
            </div>
          </Show>

          <div class="mt-3 border-t border-border/60 pt-2">
            <div class="text-xs font-medium">Devices</div>
            <Show when={deviceError()}>
              {(e) => <p role="alert" class="mt-1 text-xs text-destructive">{e()}</p>}
            </Show>
            <Show when={devices().length > 0} fallback={<p class="mt-1 text-xs text-muted-foreground">No paired devices.</p>}>
              <ul class="mt-1 flex flex-col gap-2">
                <For each={devices()}>
                  {(device) => (
                    <li class="rounded border border-border/60 p-2 text-xs">
                      <div class="flex items-center justify-between gap-2">
                        <span class="min-w-0 truncate font-medium">{device.name || device.id}</span>
                        <button
                          type="button"
                          onClick={() => void revoke(device)}
                          class="shrink-0 rounded border border-destructive/40 px-1.5 py-0.5 text-[11px] text-destructive hover:bg-destructive/10"
                        >
                          Revoke
                        </button>
                      </div>
                      <div class="mt-1 text-muted-foreground">
                        Last seen {device.lastSeen > 0 ? new Date(device.lastSeen * 1000).toLocaleString() : "never"}
                      </div>
                      <div class="mt-1 flex gap-3">
                        <For each={["input", "tabs", "app"] as const}>
                          {(key) => (
                            <label class="flex items-center gap-1">
                              <input
                                type="checkbox"
                                checked={device.grant[key]}
                                aria-label={`${device.name || device.id} ${key}`}
                                onChange={(e) => void updateGrant(device, key, e.currentTarget.checked)}
                              />
                              <span>{key}</span>
                            </label>
                          )}
                        </For>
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
                                      onChange={(e) => void setSpaces(device, space.id, e.currentTarget.checked)}
                                    />
                                    <span class="truncate">{space.name}</span>
                                  </label>
                                  <Show when={device.grant.app && device.spaceIds.includes(space.id)}>
                                    <button
                                      type="button"
                                      class="ml-4 text-xs text-muted-foreground hover:text-foreground"
                                      aria-label={`Orchestration permissions for ${device.name || device.id} in ${space.name}`}
                                      aria-expanded={grantTarget()?.device === device.id && grantTarget()?.space === space.id ? "true" : "false"}
                                      onClick={() => setGrantTarget((prev) =>
                                        prev?.device === device.id && prev.space === space.id
                                          ? null : { device: device.id, space: space.id }
                                      )}
                                    >
                                      Orchestration permissions
                                    </button>
                                    <Show when={grantTarget()?.device === device.id && grantTarget()?.space === space.id}>
                                      <fieldset class="ml-4 grid grid-cols-2 gap-1 py-1" disabled={savingGrant()}>
                                        <For each={orchestrationActions}>
                                          {(action) => (
                                            <label
                                              class="flex items-center gap-1"
                                              title={action === "cliDecisions" ? cliDecisionsHint : undefined}
                                            >
                                              <input
                                                type="checkbox"
                                                checked={device.orchestration?.[space.id]?.[action] === true}
                                                aria-label={`${device.name || device.id} ${space.name} ${actionLabel(action)}`}
                                                onChange={(e) => {
                                                  const checked = e.currentTarget.checked;
                                                  e.currentTarget.checked = device.orchestration?.[space.id]?.[action] === true;
                                                  void setAction(device, space.id, action, checked);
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
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </div>

          <button
            type="button"
            onClick={() => {
              setOpen(false);
              if (openTimer) {
                clearInterval(openTimer);
                openTimer = undefined;
              }
              props.bridge.openSettings();
            }}
            class="mt-3 text-xs text-muted-foreground underline hover:text-foreground"
          >
            Open Settings → Remote
          </button>
        </div>
      </Show>
    </div>
  );
}
