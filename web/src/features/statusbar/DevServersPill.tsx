import { invoke } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { openUrl } from "@tauri-apps/plugin-opener";
import { isRemoteWorkspace } from "@/core/remoteWorkspace";
import { remoteProxyUrl } from "@/features/preview/lib/previewUrl";
import { useLiveServerStore, liveServerName } from "@/features/live-server/liveServer";
import { Icon } from "@/ui/Icon";
import { MenuItem, MenuLabel, MenuSeparator } from "@/ui/menu-items";
import { DropdownMenu } from "@/ui/menu-popup";
import { dedupeDevServers, type DevServer } from "./lib/devServers";
import {
  Copy01Icon,
  Globe02Icon,
  Link01Icon,
  LinkSquare02Icon,
  StopCircleIcon,
  Wifi01Icon,
} from "@hugeicons/core-free-icons";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";

export function DevServersPill(props: {
  devServers?: readonly (string | DevServer)[];
  onOpenUrl?(url: string): void;
  onError?(error: unknown): void;
}) {
  const servers = createMemo(() => dedupeDevServers(props.devServers ?? []));
  const liveServers = useLiveServerStore.servers;
  const entries = createMemo(() => {
    const out: Array<{
      key: string;
      port: number;
      url: string;
      label: string;
      remoteHost: string | null;
      live?: {
        lanUrls: readonly string[];
        onShare: (lan: boolean) => void;
        onStop: () => void;
      };
    }> = [];
    const { start, stop } = useLiveServerStore.getState();
    for (const s of liveServers()) {
      out.push({
        key: `live:${s.id}`,
        port: s.port,
        url: s.url,
        label: `localhost:${s.port} · Live Server: ${liveServerName(s)}`,
        remoteHost: null,
        live: {
          lanUrls: s.lanUrls,
          onShare: (lan) => void start(s.root, { lan, workspace: s.workspace }).catch((e) => props.onError?.(e)),
          onStop: () => void stop(s.id).catch((e) => props.onError?.(e)),
        },
      });
    }
    for (const s of servers()) {
      if (s.host === null && out.some((o) => o.port === s.port)) continue;
      out.push({
        key: `${s.host ?? ""}:${s.port}`,
        port: s.port,
        url: s.url,
        label: s.url.replace(/^https?:\/\//, "").replace(/\/$/, "") + (s.host ? ` on ${s.host}` : ""),
        remoteHost: s.host,
      });
    }
    return out;
  });

  createEffect(entries, (list) => {
    if (isRemoteWorkspace()) return;
    const ports = Array.from(new Set(list.filter((s) => s.remoteHost === null).map((s) => s.port)));
    void invoke("remote_report_ports", { ports }).catch(() => {});
  });

  const [copied, setCopied] = createSignal<string | null>(null);
  const copy = (url: string) => {
    void writeText(url)
      .then(() => setCopied(url))
      .catch((e) => props.onError?.(e));
  };
  const open = (url: string) => {
    const target = isRemoteWorkspace() ? remoteProxyUrl(url) : url;
    if (props.onOpenUrl) {
      props.onOpenUrl(target);
      return;
    }
    void openUrl(target).catch((e) => props.onError?.(e));
  };

  return (
    <Show when={entries().length}>
      <DropdownMenu
        class="w-72"
        side="top"
        align="end"
        trigger={({ id, triggerId, open: isOpen, toggle, onKeyDown }) => (
          <button
            id={triggerId}
            type="button"
            aria-haspopup="menu"
            aria-expanded={isOpen() ? "true" : "false"}
            aria-controls={isOpen() ? id : undefined}
            aria-label={`Dev servers (${entries().length})`}
            title={entries().map((s) => s.url).join("\n")}
            onClick={toggle}
            onKeyDown={onKeyDown}
            class="flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <Icon icon={Link01Icon} size={12} />
            <span>{entries().length}</span>
          </button>
        )}
      >
        {() => (
          <>
            {entries().map((entry, i) => (
              <>
                {i > 0 ? <MenuSeparator /> : null}
                <MenuLabel>{entry.label}</MenuLabel>
                <MenuItem
                  disabled={entry.remoteHost !== null}
                  class="cursor-pointer gap-2 text-[12px]"
                  onSelect={() => open(entry.url)}
                >
                  <Icon icon={Globe02Icon} size={12} strokeWidth={1.75} />
                  Open in Preview
                </MenuItem>
                <MenuItem
                  disabled={entry.remoteHost !== null}
                  class="cursor-pointer gap-2 text-[12px]"
                  onSelect={() => void openUrl(entry.url).catch((e) => props.onError?.(e))}
                >
                  <Icon icon={LinkSquare02Icon} size={12} strokeWidth={1.75} />
                  Open in Browser
                </MenuItem>
                <MenuItem
                  class="cursor-pointer gap-2 text-[12px]"
                  keepOpen
                  onSelect={() => copy(entry.url)}
                >
                  <Icon icon={Copy01Icon} size={12} strokeWidth={1.75} />
                  {copied() === entry.url ? "Copied" : "Copy Address"}
                </MenuItem>
                <Show when={entry.live}>
                  {(live) => (
                    <>
                      <For each={live().lanUrls}>
                        {(url) => (
                          <MenuItem class="cursor-pointer gap-2 text-[12px]" onSelect={() => copy(url)}>
                            <Icon icon={Copy01Icon} size={12} strokeWidth={1.75} />
                            Copy {url.replace(/^https?:\/\//, "").replace(/\/$/, "")}
                          </MenuItem>
                        )}
                      </For>
                      <MenuItem class="cursor-pointer gap-2 text-[12px]" onSelect={() => live().onShare((live().lanUrls.length ?? 0) === 0)}>
                        <Icon icon={Wifi01Icon} size={12} strokeWidth={1.75} />
                        {(live().lanUrls.length ?? 0) > 0 ? "Stop Sharing on Network" : "Share on Local Network"}
                      </MenuItem>
                      <MenuItem class="cursor-pointer gap-2 text-[12px]" destructive onSelect={() => live().onStop()}>
                        <Icon icon={StopCircleIcon} size={12} strokeWidth={1.75} />
                        Stop Server
                      </MenuItem>
                    </>
                  )}
                </Show>
              </>
            ))}
          </>
        )}
      </DropdownMenu>
    </Show>
  );
}
