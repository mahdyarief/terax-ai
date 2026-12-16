import { commands, type FolderSize, type ResourceUsage_Serialize, type WorkspaceEnv } from "@/core/commands";
import { isRemoteWorkspace } from "@/core/remoteWorkspace";
import { Icon } from "@/ui/Icon";
import { formatDisk, formatFolderSize, formatResourceUsage, type ResourceUsage } from "./lib/resourceUsage";
import { Activity01Icon } from "@hugeicons/core-free-icons";
import { createMemo, createSignal, onCleanup, Show, For, untrack } from "solid-js";

/**
 * Rows 161/162/189-status: compact footer pill. Card opens on hover (mouse),
 * focus (keyboard) and tap/click (touch) -- same button, so mouse is not
 * suppressed on touch devices. sysResourceUsage is host-wide (local host);
 * folder size is LOCAL ONLY: never call sysFolderSize for SSH/WSL-remote
 * paths (it walks the local disk). For non-local envs the folder metric is
 * explicitly "unavailable (remote)" until I supplies a scoped backend.
 * Bounded polling: one timer, ceil between polls, cancel on teardown,
 * in-flight replies discarded after teardown/env switch (generation guard).
 * No automatic network probes.
 */
export function ResourceUsagePill(props: {
  folder?: string | null;
  environment?: WorkspaceEnv | null;
  visible?: boolean;
}) {
  const [usage, setUsage] = createSignal<ResourceUsage_Serialize | null>(null);
  const [folderSize, setFolderSize] = createSignal<FolderSize | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [open, setOpen] = createSignal(false);
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const isLocalFolder = () => {
    const env = props.environment;
    return !props.folder || isRemoteWorkspace()
      ? false
      : !env || env.kind === "local";
  };

  const poll = async () => {
    const gen = ++generation;
    try {
      const [u, f] = await Promise.all([
        // Remote workspace: sys_resource_usage is a Read command, but the
        // pill is local-host chrome — never call either probe remotely.
        isRemoteWorkspace()
          ? Promise.resolve(null)
          : commands.sysResourceUsage(),
        untrack(isLocalFolder)
          ? commands.sysFolderSize(props.folder!)
          : Promise.resolve(null),
      ]);
      if (disposed || gen !== generation) return;
      setUsage(u);
      setFolderSize(f);
      setError(null);
    } catch (e) {
      if (!disposed && gen === generation) setError(String(e));
    }
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { void poll().finally(schedule); }, 5000);
  };
  void Promise.resolve().then(poll).finally(schedule);
  onCleanup(() => { disposed = true; generation++; clearTimeout(timer); });

  const shown = createMemo(() => (usage() ? formatResourceUsage(usage()!) : null));
  const folderLabel = createMemo(() => {
    if (!props.folder) return "No folder";
    if (!isLocalFolder()) return "Folder size unavailable on remote host";
    const f = folderSize();
    return f ? formatFolderSize(f).size : "…";
  });

  return (
    <div class="relative" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button
        type="button"
        aria-label="Host resources"
        aria-expanded={open() ? "true" : "false"}
        title={shown() ? `${shown()!.cpu.label} · ${shown()!.memory.label}` : "Host resources unavailable"}
        onClick={() => setOpen((v) => !v)}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        class="flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
      >
        <Icon icon={Activity01Icon} size={12} />
        <Show when={shown()} fallback={<span>resources —</span>}>
          {(s) => (<><span>{s().cpu.label}</span><span class="opacity-70">{s().memory.label}</span></>)}
        </Show>
      </button>
      <Show when={open()}>
        <div
          role="dialog" aria-label="Resource usage"
          class="absolute bottom-full right-0 z-40 mb-1 w-72 rounded-xl border border-border bg-popover p-3 text-[11px] text-popover-foreground shadow-md"
        >
          <Show when={error()}>{(e) => <div class="text-destructive">Unavailable: {e()}</div>}</Show>
          <Show when={shown()} fallback={<Show when={!error()}><div class="text-muted-foreground">Loading…</div></Show>}>
            {(s) => (
              <>
                <div class="font-medium">{s().host ?? "This host"}</div>
                <div class="mt-1">{s().cpu.label} · {s().cpu.cores}{s().load ? ` · load ${s().load}` : ""}</div>
                <div>{s().memory.label} ({s().memory.used} of {s().memory.total})</div>
                <div class="text-muted-foreground">Terax processes: {s().terax}</div>
                <div class="mt-2 space-y-0.5">
                  <For each={usage()?.disks ?? []}>{(d) => { const sd = formatDisk(d); return <div>{sd.label} — {sd.percent}%</div>; }}</For>
                </div>
                <div class="mt-2 border-t border-border/60 pt-2">
                  <div class="text-muted-foreground">{props.folder ?? "Folder"}</div>
                  <div>{folderLabel()}</div>
                  <Show when={isLocalFolder() && folderSize()}>{(f) => <div class="text-muted-foreground">{formatFolderSize(f()).detail}</div>}</Show>
                </div>
              </>
            )}
          </Show>
        </div>
      </Show>
    </div>
  );
}
export type { ResourceUsage };
