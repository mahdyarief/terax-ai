import { createSignal, onCleanup, Show } from "solid-js";
import { Switch } from "@/ui/switch";

/** Wire shape of remote_access_status / _start (see lastOptions). */
export type RemoteAccessInfo = {
  running: boolean;
  viewers: number;
  https: boolean;
  urls: string[];
};

export type RemoteBind = "loopback" | "tailscale" | "all";

/** Everything the pill needs from the desktop shell. All calls go through
 *  the injected `invoke`; this module imports no Tauri API directly, so the
 *  public monitor graph stays free of native APIs. */
export type RemoteAccessBridge = {
  invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  listen(onInfo: (info: RemoteAccessInfo) => void): Promise<() => void>;
  openSettings(): void;
};

const POLL_MS = 10_000;

export const BIND_LABEL: Record<RemoteBind, string> = {
  loopback: "this computer only",
  tailscale: "Tailscale",
  all: "all interfaces",
};

function CopyableUrls(props: { urls: string[] }) {
  const [copied, setCopied] = createSignal<string | null>(null);
  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(url);
    } catch { /* clipboard unavailable */ }
  };
  return (
    <ul class="flex flex-col gap-1">
      {props.urls.map((url) => (
        <li class="flex items-center gap-2">
          <code class="min-w-0 flex-1 truncate text-xs">{url}</code>
          <button
            type="button"
            aria-label={`Copy ${url}`}
            onClick={() => void copy(url)}
            class="shrink-0 rounded border border-border px-2 py-1 text-[11px] hover:bg-accent"
          >
            {copied() === url ? "Copied" : "Copy"}
          </button>
        </li>
      ))}
    </ul>
  );
}

/**
 * Header pill for remote access. Ported from React RemoteAccessPill.
 */
export function RemoteAccessPill(props: {
  bridge: RemoteAccessBridge;
  bind?: RemoteBind;
  port?: number;
  tailscale?: boolean;
}) {
  const [info, setInfo] = createSignal<RemoteAccessInfo | null>(null);
  const [open, setOpen] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const refresh = async () => {
    try {
      const next = await props.bridge.invoke<RemoteAccessInfo>("remote_access_status");
      setInfo(next);
    } catch { /* poll again later */ }
  };

  let unlisten: (() => void) | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  void (async () => {
    await refresh();
    try {
      unlisten = await props.bridge.listen((next) => setInfo(next));
    } catch { /* poll covers it */ }
    timer = setInterval(() => void refresh(), POLL_MS);
  })();
  onCleanup(() => {
    unlisten?.();
    if (timer) clearInterval(timer);
  });

  const toggle = async () => {
    const current = info();
    if (!current) return;
    setError(null);
    try {
      if (current.running) {
        await props.bridge.invoke("remote_access_stop");
        setInfo((prev) => (prev ? { ...prev, running: false, viewers: 0 } : prev));
      } else {
        const started = await props.bridge.invoke<RemoteAccessInfo>("remote_access_start", {
          options: {
            bind: props.bind ?? "loopback",
            port: props.port ?? 0,
            tailscale: props.tailscale ?? false,
          },
        });
        setInfo(started);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const running = () => info()?.running ?? false;
  const bindLabel = () => BIND_LABEL[props.bind ?? "loopback"];

  return (
    <div class="relative">
      <button
        type="button"
        aria-expanded={open() ? "true" : "false"}
        aria-label={running() ? "Remote access on" : "Remote access off"}
        onClick={() => setOpen((v) => !v)}
        class="flex items-center gap-1.5 rounded-full border border-border px-2 py-1 text-[11px] hover:bg-accent"
      >
        <span aria-hidden="true" class={running() ? "size-1.5 rounded-full bg-emerald-500" : "size-1.5 rounded-full bg-muted-foreground"} />
        <span>{running() ? "Remote" : "Remote off"}</span>
        <Show when={running() && (info()?.viewers ?? 0) > 0}>
          <span class="rounded bg-muted px-1 tabular-nums">{info()?.viewers}</span>
        </Show>
      </button>
      <Show when={open()}>
        <div role="dialog" aria-label="Remote access" class="absolute right-0 top-full z-30 mt-2 w-72 rounded-md border border-border bg-card p-3 shadow-md">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-medium">Remote access</span>
            <Switch checked={running()} onCheckedChange={() => void toggle()} aria-label="Toggle remote access" />
          </div>
          <Show when={error()}>
            <p role="alert" class="mt-2 text-xs text-destructive">{error()}</p>
          </Show>
          <Show when={running()} fallback={<p class="mt-2 text-xs text-muted-foreground">Off. Turn it on to pair a phone or browser ({bindLabel()}).</p>}>
            <div class="mt-2 flex flex-col gap-2">
              <p class="text-xs text-muted-foreground">
                {info()?.https ? "HTTPS on." : "Tip: HTTPS lets the browser show notifications."} {bindLabel()}.
              </p>
              <CopyableUrls urls={info()?.urls ?? []} />
            </div>
          </Show>
          <button type="button" onClick={() => props.bridge.openSettings()} class="mt-3 text-xs text-muted-foreground underline hover:text-foreground">
            Open Settings → Remote
          </button>
        </div>
      </Show>
    </div>
  );
}
