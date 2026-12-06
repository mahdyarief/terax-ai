import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { CopyButton } from "@/components/ui/copy-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { isRemoteRuntime } from "@/lib/remoteRuntime";
import {
  addOtherHost,
  openOtherHost,
  type OtherHost,
  readOtherHosts,
  removeOtherHost,
  writeOtherHosts,
} from "@/modules/web-remote/otherHosts";
import { SettingRow } from "@/settings/components/SettingRow";
import { SectionHeader } from "@/settings/components/SectionHeader";
import {
  readRemoteOptions,
  writeRemoteOptions,
} from "@/modules/web-remote/lastOptions";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

type Bind = "loopback" | "tailscale" | "all";

type RemoteInfo = {
  running: boolean;
  bind: Bind | null;
  port: number | null;
  urls: string[];
  viewers: number;
  https: boolean;
  allowPlainLan: boolean;
};

type Grant = { input: boolean; tabs: boolean; app: boolean };

type PairedDevice = {
  id: string;
  name: string;
  grant: Grant;
  createdAt: number;
  lastSeen: number;
};

type Pairing = { code: string; url: string; expiresInSec: number };

type AuditEntry = {
  timestampMs: number;
  deviceId: string;
  deviceName: string;
  cmd: string;
  class: string;
};

const BIND_LABEL: Record<Bind, string> = {
  loopback: "This computer only",
  tailscale: "Tailscale",
  all: "All interfaces",
};

const BIND_HINT: Record<Bind, string> = {
  loopback: "Only this machine can reach it.",
  tailscale: "This machine's 100.x address, encrypted by WireGuard.",
  all: "Every interface. Plain HTTP there is readable by the local network.",
};

function when(ms: number): string {
  if (!ms) return "never";
  return new Date(ms).toLocaleString();
}

/** Device times come from the store in seconds since the epoch. */
function whenSeconds(seconds: number): string {
  return when(seconds * 1000);
}

/**
 * Remote access: the listener, its pairings and the devices that may watch —
 * or type — into this machine's terminals.
 */
/**
 * Grants, revoking and the listener are managed on the desktop only: the
 * bridge refuses those commands from a browser, so a paired device cannot
 * widen its own access. A browser may list devices and pair new ones.
 */
export function RemoteSection() {
  return isRemoteRuntime() ? <RemoteSectionInBrowser /> : <DesktopRemoteSection />;
}

/** Seen within this long counts as connected now. */
const CONNECTED_MS = 2 * 60 * 1000;

export function grantSummary(grant: Grant): string {
  const parts = [
    grant.input ? "type" : null,
    grant.tabs ? "tabs" : null,
    grant.app ? "full app" : null,
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "watch only";
}

/**
 * In a browser: the paired devices and a pairing code for another one.
 * Grants, revoking and the listener stay on the machine itself, so a paired
 * device cannot widen its own access; a device paired from here starts
 * watch-only.
 */
/**
 * One device row in a browser. Another device can be deleted from here (a
 * device with the app grant only); this device can never delete itself.
 */
export function DeviceRowInBrowser({
  device,
  isThisDevice,
  connected,
  onDelete,
}: {
  device: PairedDevice;
  isThisDevice: boolean;
  connected: boolean;
  onDelete: (device: PairedDevice) => void;
}) {
  return (
    <SettingRow
      title={isThisDevice ? `${device.name} (this device)` : device.name}
      description={`Paired ${whenSeconds(device.createdAt)} · last seen ${whenSeconds(device.lastSeen)}`}
    >
      <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
        <span>{grantSummary(device.grant)}</span>
        <span
          className={
            connected
              ? "rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-600 dark:text-emerald-400"
              : "rounded bg-muted px-1.5 py-0.5"
          }
        >
          {connected ? "Connected" : "Offline"}
        </span>
        {isThisDevice ? null : (
          <Button size="sm" variant="ghost" onClick={() => onDelete(device)}>
            Delete
          </Button>
        )}
      </div>
    </SettingRow>
  );
}

/** Names the device before ending its access; used by both sections. */
function DeleteDeviceDialog({
  device,
  onCancel,
  onConfirm,
}: {
  device: PairedDevice | null;
  onCancel: () => void;
  onConfirm: (device: PairedDevice) => void;
}) {
  return (
    <AlertDialog
      open={device !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Delete {device?.name ?? "this device"}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            Its browser session ends at once and it must pair again to come
            back. This cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            onClick={() => {
              if (device) onConfirm(device);
            }}
          >
            Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function RemoteSectionInBrowser() {
  const [devices, setDevices] = useState<PairedDevice[]>([]);
  const [me, setMe] = useState<string | null>(null);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PairedDevice | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(() => {
    void invoke<PairedDevice[]>("remote_devices_list")
      .then(setDevices)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    refresh();
    void fetch("/api/me")
      .then((r) => (r.ok ? r.json() : null))
      .then((info: { id?: string } | null) => setMe(info?.id ?? null))
      .catch(() => undefined);
    const timer = window.setInterval(refresh, 15_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const pair = async () => {
    setBusy(true);
    try {
      setPairing(await invoke<Pairing>("remote_pairing_start"));
      refresh();
    } catch (e) {
      toast.error("Could not create a pairing code", { description: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const forget = async (device: PairedDevice) => {
    setPendingDelete(null);
    setBusy(true);
    try {
      const response = await fetch("/api/devices/forget", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "X-Terax-Remote": "1",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ id: device.id }),
      });
      if (!response.ok) {
        const message = (await response.text()).trim();
        throw new Error(message || `Request failed (${response.status})`);
      }
      toast.success(`Deleted ${device.name}`);
      refresh();
    } catch (e) {
      toast.error("Could not delete the device", {
        description: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setBusy(false);
    }
  };

  const now = Date.now();
  return (
    <div className="flex flex-col gap-6">
      <SectionHeader
        title="Remote access"
        description="Pair another device and see which devices are paired. A device with full app access can delete another one here; grants, pairing and the listener are managed in Terax on the machine itself."
      />

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <Label>Pair a device</Label>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void pair()}
          >
            {pairing ? "New code" : "Pair a device"}
          </Button>
        </div>
        {pairing ? (
          <SettingRow
            title={pairing.code}
            description={`Expires in ${Math.round(pairing.expiresInSec / 60)} minutes. Open the link on the new device and give it a name. It starts watch-only.`}
          >
            <div className="flex items-center gap-2">
              <code className="max-w-72 truncate rounded bg-muted px-2 py-1 text-[11px]">
                {pairing.url}
              </code>
              <CopyButton text={pairing.url} label="Copy link" />
            </div>
          </SettingRow>
        ) : (
          <p className="px-1 text-[11px] text-muted-foreground">
            Each code works once, for ten minutes. Earlier codes keep working.
          </p>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <Label>Devices</Label>
        {devices.length === 0 ? (
          <p className="px-1 text-[11px] text-muted-foreground">
            No device has paired yet.
          </p>
        ) : (
          devices.map((device) => (
            <DeviceRowInBrowser
              key={device.id}
              device={device}
              isThisDevice={device.id === me}
              connected={now - device.lastSeen * 1000 < CONNECTED_MS}
              onDelete={setPendingDelete}
            />
          ))
        )}
      </div>

      <OtherHostsInBrowser />

      <DeleteDeviceDialog
        device={pendingDelete}
        onCancel={() => setPendingDelete(null)}
        onConfirm={(device) => void forget(device)}
      />
    </div>
  );
}

/** Other hosts to switch to, kept in this browser; see `otherHosts.ts`. */
function OtherHostsInBrowser() {
  const [hosts, setHosts] = useState<OtherHost[]>(() => readOtherHosts());
  const [address, setAddress] = useState("");
  const [label, setLabel] = useState("");

  const save = (next: OtherHost[]) => {
    writeOtherHosts(next);
    setHosts(next);
  };
  const add = () => {
    const result = addOtherHost(hosts, address, label, window.location.origin);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    save(result.hosts);
    setAddress("");
    setLabel("");
  };

  return (
    <div className="flex flex-col gap-2">
      <Label>Other Terax hosts</Label>
      <p className="px-1 text-[11px] text-muted-foreground">
        Kept in this browser only. Each host pairs separately.
      </p>
      {hosts.map((host) => (
        <SettingRow
          key={host.origin}
          title={host.label ?? host.origin}
          description={host.label ? host.origin : undefined}
        >
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => openOtherHost(host.origin)}
            >
              Open
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => save(removeOtherHost(hosts, host.origin))}
            >
              Remove
            </Button>
          </div>
        </SettingRow>
      ))}
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          add();
        }}
      >
        <Input
          aria-label="Host address"
          placeholder="https://name.tailnet.ts.net"
          value={address}
          onChange={(event) => setAddress(event.target.value)}
        />
        <Input
          aria-label="Label"
          placeholder="Label (optional)"
          className="w-40"
          value={label}
          onChange={(event) => setLabel(event.target.value)}
        />
        <Button size="sm" type="submit" disabled={!address.trim()}>
          Add
        </Button>
      </form>
    </div>
  );
}

function DesktopRemoteSection() {
  const [info, setInfo] = useState<RemoteInfo | null>(null);
  const [devices, setDevices] = useState<PairedDevice[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  // The last start, so the form matches what the status bar would turn on.
  const [last] = useState(readRemoteOptions);
  const [bind, setBind] = useState<Bind>(last.bind);
  const [port, setPort] = useState(last.port);
  const [plainLan, setPlainLan] = useState(last.allowPlainLan);
  const [https, setHttps] = useState(last.https);
  const [pendingDelete, setPendingDelete] = useState<PairedDevice | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [status, list, entries] = await Promise.all([
        invoke<RemoteInfo>("remote_access_status"),
        invoke<PairedDevice[]>("remote_devices_list"),
        invoke<AuditEntry[]>("remote_audit_log").catch(() => []),
      ]);
      setInfo(status);
      setDevices(list);
      setAudit(entries);
      if (status.bind) setBind(status.bind);
      if (status.port) setPort(status.port);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }, []);

  useEffect(() => {
    void refresh();
    const unlisten = listen<RemoteInfo>("terax:remote-access", (event) => {
      setInfo(event.payload);
      void invoke<PairedDevice[]>("remote_devices_list")
        .then(setDevices)
        .catch(() => undefined);
    });
    return () => {
      void unlisten.then((stop) => stop());
    };
  }, [refresh]);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  const start = () =>
    run(async () => {
      const options = {
        bind,
        port,
        allowPlainLan: plainLan,
        https: https && bind === "tailscale",
      };
      await invoke("remote_access_start", options);
      writeRemoteOptions(options);
    });

  const stop = () => {
    setPairing(null);
    return run(() => invoke("remote_access_stop"));
  };

  const pair = () =>
    run(async () => {
      const next = await invoke<Pairing>("remote_pairing_start");
      setPairing(next);
    });

  const update = (device: PairedDevice, grant: Grant) =>
    run(() =>
      invoke("remote_device_update", {
        id: device.id,
        grant,
      }),
    );

  // The toast fires only once the command succeeded, not before it.
  const forget = (device: PairedDevice) =>
    run(async () => {
      await invoke("remote_device_revoke", { id: device.id });
      setPendingDelete(null);
      toast.success(`Deleted ${device.name}`);
    });

  const running = info?.running === true;

  return (
    <div className="flex flex-col gap-6">
      <SectionHeader
        title="Remote access"
        description="Watch and type into this machine's terminal tabs from a browser, over Tailscale or the local network."
      />

      {error ? (
        <p className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-[11.5px] text-destructive">
          {error}
        </p>
      ) : null}

      <div className="flex flex-col gap-2">
        <Label>Server</Label>
        <SettingRow
          title={running ? "Remote access is on" : "Remote access is off"}
          description={
            running && info
              ? `${info.viewers} connected ${info.viewers === 1 ? "viewer" : "viewers"}${info.https ? " · HTTPS" : ""}`
              : "Nothing listens until you turn it on."
          }
        >
          <Switch
            checked={running}
            disabled={busy}
            onCheckedChange={(next) => void (next ? start() : stop())}
          />
        </SettingRow>

        <SettingRow title="Bind" description={BIND_HINT[bind]}>
          <Select
            value={bind}
            onValueChange={(value) => setBind(value as Bind)}
            disabled={running || busy}
          >
            <SelectTrigger className="h-8 w-48 text-[12px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(BIND_LABEL) as Bind[]).map((id) => (
                <SelectItem key={id} value={id}>
                  {BIND_LABEL[id]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>

        <SettingRow
          title="Port"
          description="The port the browser opens. Terax uses 7681 by default."
        >
          <Input
            type="number"
            min={1}
            max={65535}
            value={port}
            disabled={running || busy}
            onChange={(event) => setPort(Number(event.target.value) || 7681)}
            className="h-8 w-24 text-[12px]"
          />
        </SettingRow>

        {bind === "tailscale" ? (
          <SettingRow
            title="Use HTTPS (tailscale serve)"
            description="Tailscale terminates TLS on 443 and proxies here, so the browser gets a real certificate. Refused if serve is already configured."
          >
            <Switch
              checked={https}
              disabled={running || busy}
              onCheckedChange={setHttps}
            />
          </SettingRow>
        ) : null}

        {bind === "all" ? (
          <SettingRow
            title="Allow plain HTTP on the local network"
            description="Without this, binding every interface is refused until you opt in."
          >
            <Switch
              checked={plainLan}
              disabled={running || busy}
              onCheckedChange={setPlainLan}
            />
          </SettingRow>
        ) : null}

        {running && info ? (
          <SettingRow
            title="Open it at"
            description="On another device on the same network."
          >
            <div className="flex items-center gap-2">
              <code className="max-w-64 truncate rounded bg-muted px-2 py-1 text-[11px]">
                {info.urls[0] ?? "—"}
              </code>
              {info.urls[0] ? (
                <CopyButton text={info.urls[0]} label="Copy" />
              ) : null}
            </div>
          </SettingRow>
        ) : null}
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <Label>Pair a device</Label>
          <Button
            size="sm"
            variant="outline"
            disabled={!running || busy}
            onClick={() => void pair()}
          >
            {pairing ? "New code" : "Pair a device"}
          </Button>
        </div>
        {pairing ? (
          <SettingRow
            title={pairing.code}
            description={`Expires in ${Math.round(pairing.expiresInSec / 60)} minutes. Open the link on the new device and give it a name.`}
          >
            <div className="flex items-center gap-2">
              <code className="max-w-72 truncate rounded bg-muted px-2 py-1 text-[11px]">
                {pairing.url}
              </code>
              <CopyButton text={pairing.url} label="Copy link" />
            </div>
          </SettingRow>
        ) : (
          <p className="px-1 text-[11px] text-muted-foreground">
            A pairing code works once, for ten minutes.
          </p>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <Label>Devices</Label>
        {devices.length === 0 ? (
          <p className="px-1 text-[11px] text-muted-foreground">
            No device has paired yet.
          </p>
        ) : (
          <>
            <p className="px-1 text-[11px] text-muted-foreground">
              Full app access lets this device run anything you can.
            </p>
            {devices.map((device) => (
            <SettingRow
              key={device.id}
              title={device.name}
              description={`Paired ${whenSeconds(device.createdAt)} · last seen ${whenSeconds(device.lastSeen)}`}
            >
              <div className="flex items-center gap-4">
                <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  Type
                  <Switch
                    checked={device.grant.input}
                    onCheckedChange={(next) =>
                      void update(device, { ...device.grant, input: next })
                    }
                  />
                </span>
                <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  Tabs
                  <Switch
                    checked={device.grant.tabs}
                    onCheckedChange={(next) =>
                      void update(device, { ...device.grant, tabs: next })
                    }
                  />
                </span>
                <span className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  App
                  <Switch
                    checked={device.grant.app}
                    onCheckedChange={(next) =>
                      void update(device, { ...device.grant, app: next })
                    }
                  />
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setPendingDelete(device)}
                >
                  Delete
                </Button>
              </div>
            </SettingRow>
          ))}
          </>
        )}
      </div>

      <DeleteDeviceDialog
        device={pendingDelete}
        onCancel={() => setPendingDelete(null)}
        onConfirm={(device) => void forget(device)}
      />

      {audit.length > 0 ? (
        <div className="flex flex-col gap-2">
          <Label>Recent remote commands</Label>
          <div className="max-h-44 overflow-y-auto rounded-md border border-border/60 bg-card/40 px-3 py-2 text-[11px]">
            {audit.slice(0, 50).map((entry, idx) => (
              <div
                key={`${entry.timestampMs}-${entry.cmd}-${idx}`}
                className="flex items-center justify-between gap-2 py-0.5 text-muted-foreground"
              >
                <span className="truncate font-mono text-foreground">
                  {entry.cmd}
                </span>
                <span className="shrink-0">
                  {entry.deviceName} · {entry.class} · {when(entry.timestampMs)}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
