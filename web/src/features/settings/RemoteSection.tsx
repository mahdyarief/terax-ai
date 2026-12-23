import {
  commands,
  type DeviceInfo_Serialize,
  type Grant_Serialize,
  type PairingInfo,
  type RemoteAccessInfo_Serialize,
} from "@/core/commands";
import {
  readRemoteOptions,
  type RemoteBindChoice,
  writeRemoteOptions,
} from "@/features/web-remote/lastOptions";
import {
  addOtherHost,
  openOtherHost,
  readOtherHosts,
  removeOtherHost,
  writeOtherHosts,
  type OtherHost,
} from "@/features/web-remote/otherHosts";
import {
  getRemoteContext,
  hasFullAccess,
  isRemoteWorkspace,
} from "@/core/remoteWorkspace";
import { DeviceList } from "@/features/web-remote/DeviceList";
import { relayDeviceId } from "@/features/spaces/lib/windows";
import { useTopic } from "@/core/state";
import type { WorkspaceView_Serialize } from "@/core/bindings";
import { Button } from "@/ui/button";
import { AlertDialog } from "@/ui/dialog";
import { Input } from "@/ui/input";
import { Select } from "@/ui/select";
import { Switch } from "@/ui/switch";
import { toast } from "@/ui/toast";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { createSignal, type Element, For, onCleanup, Show } from "solid-js";
import { describeError, SectionHeader, SettingRow } from "./form";

type AuditEntry = {
  timestampMs: number;
  deviceId: string;
  deviceName: string;
  cmd: string;
  class: string;
};

const BIND_LABEL: Record<RemoteBindChoice, string> = {
  loopback: "This computer only",
  tailscale: "Tailscale",
  all: "All interfaces",
};

const BIND_HINT: Record<RemoteBindChoice, string> = {
  loopback: "Only this machine can reach it.",
  tailscale: "This machine's 100.x address, encrypted by WireGuard.",
  all: "Every interface. Plain HTTP there is readable by the local network.",
};

/** Device times come from the store in seconds since the epoch. */
function whenSeconds(seconds: number): string {
  return seconds ? new Date(seconds * 1000).toLocaleString() : "never";
}

function Label(props: { children: Element }) {
  return (
    <span class="text-[11px] font-medium tracking-tight text-muted-foreground">
      {props.children}
    </span>
  );
}

function CopyButton(props: { text: string; label: string }) {
  const [copied, setCopied] = createSignal(false);
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={() =>
        void navigator.clipboard.writeText(props.text).then(
          () => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          },
          () => toast.error("Could not copy"),
        )
      }
    >
      {copied() ? "Copied" : props.label}
    </Button>
  );
}

/**
 * Remote access: the listener, its pairings and the devices that may watch,
 * or type, into this machine's terminals. The listener stays on the desktop.
 * A browser with full access may change or delete other devices, never its
 * own; without full access the device list is read-only.
 */
export function RemoteSection() {
  const [info, setInfo] = createSignal<RemoteAccessInfo_Serialize | null>(null);
  const [devices, setDevices] = createSignal<DeviceInfo_Serialize[]>([]);
  const [audit, setAudit] = createSignal<AuditEntry[]>([]);
  const [pairing, setPairing] = createSignal<PairingInfo | null>(null);
  // The last start, so the form matches what the status bar would turn on.
  const last = readRemoteOptions();
  const [bind, setBind] = createSignal<RemoteBindChoice>(last.bind);
  const [port, setPort] = createSignal(last.port);
  const [plainLan, setPlainLan] = createSignal(last.allowPlainLan);
  const [https, setHttps] = createSignal(last.https);
  const [pendingDelete, setPendingDelete] =
    createSignal<DeviceInfo_Serialize | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const refresh = async () => {
    try {
      const [status, list, entries] = await Promise.all([
        commands.remoteAccessStatus(),
        commands.remoteDevicesList(),
        invoke<AuditEntry[]>("remote_audit_log").catch(() => []),
      ]);
      setInfo(status);
      setDevices(list);
      setAudit(entries);
      if (status.bind) setBind(status.bind as RemoteBindChoice);
      if (status.port) setPort(status.port);
    } catch (failure) {
      setError(describeError(failure));
    }
  };
  void refresh();
  const unlisten = listen<RemoteAccessInfo_Serialize>(
    "terax:remote-access",
    (event) => {
      setInfo(event.payload);
      void commands.remoteDevicesList().then(setDevices, () => undefined);
    },
  );
  onCleanup(() => void unlisten.then((stop) => stop(), () => undefined));

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await refresh();
    } catch (failure) {
      setError(describeError(failure));
    } finally {
      setBusy(false);
    }
  };

  const start = () =>
    run(async () => {
      const options = {
        bind: bind(),
        port: port(),
        allowPlainLan: plainLan(),
        https: https() && bind() === "tailscale",
      };
      await commands.remoteAccessStart(
        options.bind,
        options.port,
        options.allowPlainLan,
        options.https,
      );
      writeRemoteOptions(options);
    });
  const stop = () => {
    setPairing(null);
    return run(() => commands.remoteAccessStop());
  };
  const pair = () => run(async () => setPairing(await commands.remotePairingStart()));
  const update = (device: DeviceInfo_Serialize, grant: Grant_Serialize) =>
    run(() => commands.remoteDeviceUpdate(device.id, grant));
  // The toast fires only once the command succeeded, not before it.
  const forget = (device: DeviceInfo_Serialize) =>
    run(async () => {
      await commands.remoteDeviceRevoke(device.id);
      setPendingDelete(null);
      toast.success(`Deleted ${device.name}`);
    });

  // A browser with full access may pair a device and manage other devices;
  // the listener stays on the desktop, and its own row has no controls.
  const browser = isRemoteWorkspace();
  const context = browser ? getRemoteContext() : null;
  const fullAccess = hasFullAccess();
  const running = () => info()?.running === true;
  const locked = () => browser || running() || busy();
  const APP_CONTROL_HINT =
    "App gives full control of this computer: it turns on Type and Tabs too.";
  const nextGrant = (
    device: DeviceInfo_Serialize,
    key: keyof Grant_Serialize,
    next: boolean,
  ): Grant_Serialize => {
    const grant: Grant_Serialize = { ...device.grant, [key]: next };
    if (key === "app" && next) {
      grant.input = true;
      grant.tabs = true;
    } else if (key !== "app" && !next && device.grant.app) {
      grant.app = false;
    }
    return grant;
  };
  const grantSwitch = (
    device: DeviceInfo_Serialize,
    key: keyof Grant_Serialize,
    label: string,
  ) => (
    <span class="flex items-center gap-1.5 text-[11px] text-muted-foreground">
      {label}
      <Switch
        aria-label={`${device.name} ${label}`}
        checked={device.grant[key]}
        disabled={browser}
        onCheckedChange={(next) =>
          void update(device, nextGrant(device, key, next))
        }
      />
    </span>
  );

  return (
    <div class="flex flex-col gap-6">
      <SectionHeader
        title="Remote access"
        description="Watch and type into this machine's terminal tabs from a browser, over Tailscale or the local network."
      />
      <Show when={error()}>
        <p class="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-[11.5px] text-destructive">
          {error()}
        </p>
      </Show>
      <Show when={browser}>
        <p class="px-1 text-[11px] text-muted-foreground">
          {context?.session.headless === true
            ? "Set by the options Terax was started with."
            : "Change this in the Terax window."}
        </p>
      </Show>

      <div class="flex flex-col gap-2">
        <Label>Server</Label>
        <SettingRow
          label={running() ? "Remote access is on" : "Remote access is off"}
          description={((current) =>
            running() && current
              ? `${current.viewers} connected ${current.viewers === 1 ? "viewer" : "viewers"}${current.https ? " · HTTPS" : ""}`
              : "Nothing listens until you turn it on.")(info())}
        >
          <Switch
            aria-label="Remote access"
            checked={running()}
            disabled={browser || busy()}
            onCheckedChange={(next) => void (next ? start() : stop())}
          />
        </SettingRow>
        <SettingRow label="Bind" description={BIND_HINT[bind()]}>
          <Show
            when={!locked()}
            fallback={<span class="text-[12px]">{BIND_LABEL[bind()]}</span>}
          >
            <Select<RemoteBindChoice>
              label="Bind"
              value={bind()}
              options={(Object.keys(BIND_LABEL) as RemoteBindChoice[]).map(
                (id) => ({ value: id, label: BIND_LABEL[id] }),
              )}
              onChange={setBind}
              class="h-8 w-48 text-[12px]"
              itemClass="text-[12px]"
            />
          </Show>
        </SettingRow>
        <SettingRow
          label="Port"
          description="The port the browser opens. Terax uses 7681 by default."
        >
          <Input
            type="number"
            min={1}
            max={65535}
            value={port()}
            disabled={locked()}
            aria-label="Port"
            onChange={(e) => setPort(Number(e.currentTarget.value) || 7681)}
            class="h-8 w-24 text-[12px]"
          />
        </SettingRow>
        <Show when={bind() === "tailscale"}>
          <SettingRow
            label="Use HTTPS (tailscale serve)"
            description="Tailscale terminates TLS on 443 and proxies here, so the browser gets a real certificate. Refused if serve is already configured."
          >
            <Switch
              aria-label="Use HTTPS"
              checked={https()}
              disabled={locked()}
              onCheckedChange={setHttps}
            />
          </SettingRow>
        </Show>
        <Show when={bind() === "all"}>
          <SettingRow
            label="Allow plain HTTP on the local network"
            description="Without this, binding every interface is refused until you opt in."
          >
            <Switch
              aria-label="Allow plain HTTP on the local network"
              checked={plainLan()}
              disabled={locked()}
              onCheckedChange={setPlainLan}
            />
          </SettingRow>
        </Show>
        <Show when={running() && info()}>
          <SettingRow
            label="Open it at"
            description="On another device on the same network."
          >
            <div class="flex items-center gap-2">
              <code class="max-w-64 truncate rounded bg-muted px-2 py-1 text-[11px]">
                {info()?.urls[0] ?? "—"}
              </code>
              <Show when={info()?.urls[0]}>
                {(url) => <CopyButton text={url()} label="Copy" />}
              </Show>
            </div>
          </SettingRow>
        </Show>
      </div>

      <div class="flex flex-col gap-2">
        <div class="flex items-center justify-between">
          <Label>Pair a device</Label>
          <Button
            size="sm"
            variant="outline"
            disabled={!running() || busy()}
            onClick={() => void pair()}
          >
            {pairing() ? "New code" : "Pair a device"}
          </Button>
        </div>
        <Show
          when={pairing()}
          fallback={
            <p class="px-1 text-[11px] text-muted-foreground">
              A pairing code works once, for ten minutes.
            </p>
          }
        >
          {(p) => (
            <SettingRow
              label={p().code}
              description={`Expires in ${Math.round(p().expiresInSec / 60)} minutes. Open the link on the new device and give it a name.`}
            >
              <div class="flex items-center gap-2">
                <code class="max-w-72 truncate rounded bg-muted px-2 py-1 text-[11px]">
                  {p().url}
                </code>
                <CopyButton text={p().url} label="Copy link" />
              </div>
            </SettingRow>
          )}
        </Show>
      </div>

      <Show
        when={browser && fullAccess}
        fallback={
          <div class="flex flex-col gap-2">
            <Label>Devices</Label>
            <Show when={browser}>
              <p class="px-1 text-[11px] text-muted-foreground">
                Changing devices needs full access.
              </p>
            </Show>
            <Show
              when={devices().length > 0}
              fallback={
                <p class="px-1 text-[11px] text-muted-foreground">
                  No device has paired yet.
                </p>
              }
            >
              <p class="px-1 text-[11px] text-muted-foreground">
                Full app access lets this device run anything you can.
              </p>
              <For each={devices()}>
                {(device) => (
                  <SettingRow
                    label={device.name}
                    description={`Paired ${whenSeconds(device.createdAt)} · last seen ${whenSeconds(device.lastSeen)}`}
                  >
                    <div class="flex items-center gap-4">
                      {grantSwitch(device, "input", "Type")}
                      {grantSwitch(device, "tabs", "Tabs")}
                      {grantSwitch(device, "app", "App")}
                      <span class="text-[11px] text-muted-foreground">
                        {APP_CONTROL_HINT}
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={browser}
                        onClick={() => setPendingDelete(device)}
                      >
                        Delete
                      </Button>
                    </div>
                  </SettingRow>
                )}
              </For>
            </Show>
          </div>
        }
      >
        <BrowserDevices
          selfDeviceId={
            context ? relayDeviceId(context.session.label) : null
          }
        />
      </Show>

      <Show when={pendingDelete()} keyed>
        {(device) => (
          <AlertDialog
            title={`Delete ${device.name}?`}
            description="Its browser session ends at once and it must pair again to come back. This cannot be undone."
            onDismiss={() => setPendingDelete(null)}
          >
            <div class="flex justify-end gap-2">
              <Button
                size="sm"
                variant="outline"
                data-dialog-initial-focus
                onClick={() => setPendingDelete(null)}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                variant="destructive"
                onClick={() => void forget(device)}
              >
                Delete
              </Button>
            </div>
          </AlertDialog>
        )}
      </Show>

      <Show when={browser}>
        <OtherHostsInBrowser />
      </Show>

      <Show when={audit().length > 0}>
        <div class="flex flex-col gap-2">
          <Label>Recent remote commands</Label>
          <div class="max-h-44 overflow-y-auto rounded-md border border-border/60 bg-card/40 px-3 py-2 text-[11px]">
            <For each={audit().slice(0, 50)}>
              {(entry) => (
                <div class="flex items-center justify-between gap-2 py-0.5 text-muted-foreground">
                  <span class="truncate font-mono text-foreground">{entry.cmd}</span>
                  <span class="shrink-0">
                    {entry.deviceName} · {entry.class} · {new Date(entry.timestampMs).toLocaleString()}
                  </span>
                </div>
              )}
            </For>
          </div>
        </div>
      </Show>
    </div>
  );
}


export function OtherHostsInBrowser() {
  const [hosts, setHosts] = createSignal<OtherHost[]>(readOtherHosts());
  const [address, setAddress] = createSignal("");
  const [label, setLabel] = createSignal("");

  const save = (next: OtherHost[]) => {
    writeOtherHosts(next);
    setHosts(next);
  };
  const add = () => {
    const result = addOtherHost(hosts(), address(), label(), window.location.origin);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    save(result.hosts);
    setAddress("");
    setLabel("");
  };

  return (
    <div class="flex flex-col gap-2">
      <Label>Other Terax hosts</Label>
      <p class="px-1 text-[11px] text-muted-foreground">
        Kept in this browser only. Each host pairs separately.
      </p>
      <For each={hosts()}>
        {(host) => (
          <SettingRow
            label={host.label ?? host.origin}
            description={host.label ? host.origin : undefined}
          >
            <div class="flex items-center gap-2">
              <Button size="sm" variant="outline" onClick={() => openOtherHost(host.origin)}>
                Open
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => save(removeOtherHost(hosts(), host.origin))}
              >
                Remove
              </Button>
            </div>
          </SettingRow>
        )}
      </For>
      <form
        class="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          add();
        }}
      >
        <Input
          aria-label="Host address"
          placeholder="https://name.tailnet.ts.net"
          value={address()}
          onInput={(e) => setAddress(e.currentTarget.value)}
          onChange={(e) => setAddress(e.currentTarget.value)}
        />
        <Input
          aria-label="Label"
          placeholder="Label (optional)"
          class="w-40"
          value={label()}
          onInput={(e) => setLabel(e.currentTarget.value)}
          onChange={(e) => setLabel(e.currentTarget.value)}
        />
        <Button size="sm" type="submit" disabled={!address().trim()}>
          Add
        </Button>
      </form>
    </div>
  );
}

function BrowserDevices(props: { selfDeviceId: string | null }) {
  const workspace = useTopic("workspace") as {
    value?: WorkspaceView_Serialize;
  };
  const spaces = () => workspace.value?.spaces ?? [];
  return (
    <DeviceList
      bridge={{ invoke }}
      spaces={spaces()}
      selfDeviceId={props.selfDeviceId}
    />
  );
}
