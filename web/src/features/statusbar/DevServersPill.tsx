import { invoke } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { openUrl } from "@tauri-apps/plugin-opener";
import { isRemoteWorkspace } from "@/core/remoteWorkspace";
import { Icon } from "@/ui/Icon";
import { MenuItem } from "@/ui/menu-items";
import { DropdownMenu } from "@/ui/menu-popup";
import { dedupeDevServers, type DevServer } from "./lib/devServers";
import { Link01Icon } from "@hugeicons/core-free-icons";
import { createEffect, createMemo, createSignal, Show } from "solid-js";

/**
 * Row 162 + 113 portion: dev URLs are supplied by I (filtered from B's
 * onDevServer live output). Validated + deduped here; copy/open only.
 * No automatic network probes. For SSH dev servers the authorized port is
 * the one B reported; opening uses the browser proxy via I's wiring
 * (prop `openUrl` override), never a client-guessed port.
 */
export function DevServersPill(props: {
  devServers?: readonly (string | DevServer)[];
  onOpenUrl?(url: string): void;
  onError?(error: unknown): void;
}) {
  const servers = createMemo(() => dedupeDevServers(props.devServers ?? []));
  // Report the local (non-SSH) ports to the backend so the remote proxy
  // knows which ports /proxy/ may reach. Only the desktop does this.
  createEffect(servers, (list) => {
    if (isRemoteWorkspace()) return;
    const ports = Array.from(
      new Set(list.filter((s) => s.host === null).map((s) => s.port)),
    );
    void invoke("remote_report_ports", { ports }).catch(() => {});
  });
  const [copied, setCopied] = createSignal<string | null>(null);
  const copy = (url: string) => {
    void writeText(url).then(() => setCopied(url), (e) => props.onError?.(e));
  };
  const open = (url: string) => {
    if (props.onOpenUrl) { props.onOpenUrl(url); return; }
    void openUrl(url).catch((e) => props.onError?.(e));
  };
  return (
    <Show when={servers().length}>
      <DropdownMenu
        class="w-72" side="top" align="end"
        trigger={({ id, triggerId, open: isOpen, toggle, onKeyDown }) => (
          <button
            id={triggerId} type="button" aria-haspopup="menu"
            aria-expanded={isOpen() ? "true" : "false"}
            aria-controls={isOpen() ? id : undefined}
            aria-label={`Dev servers (${servers().length})`}
            title={servers().map((s) => s.url).join("\n")}
            onClick={toggle} onKeyDown={onKeyDown}
            class="flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <Icon icon={Link01Icon} size={12} />
            <span>{servers().length}</span>
          </button>
        )}
      >
        {() => (
          <>
            {servers().map((s) => (
              <>
                <MenuItem class="cursor-pointer gap-2 text-[12px]" onSelect={() => open(s.url)}>
                  <span class="min-w-0 flex-1 truncate">{s.url}{s.host ? ` (${s.host})` : ""}</span>
                </MenuItem>
                <MenuItem class="cursor-pointer gap-2 text-[12px]" keepOpen onSelect={() => copy(s.url)}>
                  <span class="min-w-0 flex-1 truncate">{copied() === s.url ? "Copied" : "Copy URL"}</span>
                </MenuItem>
              </>
            ))}
          </>
        )}
      </DropdownMenu>
    </Show>
  );
}
