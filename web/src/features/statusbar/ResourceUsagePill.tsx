import {
  commands,
  type FolderSize,
  type ResourceUsage_Serialize,
  type WorkspaceEnv,
} from "@/core/commands";
import { isRemoteWorkspace } from "@/core/remoteWorkspace";
import {
  sysResourceSnapshot,
  type ScopedResourceSnapshot,
} from "@/web/remoteApi";
import { Icon } from "@/ui/Icon";
import {
  diskFor,
  formatDisk,
  formatFolderSize,
  formatResourceUsage,
  formatSize,
  scopedResourceUsage,
} from "./lib/resourceUsage";
import { DashboardSpeed01Icon } from "@hugeicons/core-free-icons";

const BUSY_TEXT = "text-amber-600 dark:text-amber-400";
import { Portal } from "@solidjs/web";
import {
  createMemo,
  createSignal,
  onCleanup,
  Show,
  For,
  untrack,
} from "solid-js";

/**
 * Rows 161/162/189-status: compact footer pill. Card opens on hover (mouse),
 * focus (keyboard) and tap/click (touch) -- same button, so mouse is not
 * suppressed on touch devices. sysResourceUsage is host-wide (local host);
 * folder size is LOCAL ONLY: never call sysFolderSize for SSH/WSL-remote
 * paths (it walks the local disk). In a remote browser only the scoped
 * sys_resource_snapshot is allowed (§3.2).
 * Bounded polling: one timer, ceil between polls, cancel on teardown,
 * in-flight replies discarded after teardown/env switch (generation guard).
 * No automatic network probes.
 */
export function ResourceUsagePill(props: {
  folder?: string | null;
  environment?: WorkspaceEnv | null;
  spaceId?: string | null;
  visible?: boolean;
  /** Compact footer: CPU % only (§8.2). */
  compact?: boolean;
}) {
  const [usage, setUsage] = createSignal<ResourceUsage_Serialize | null>(null);
  const [scoped, setScoped] = createSignal<ScopedResourceSnapshot | null>(null);
  const [folderSize, setFolderSize] = createSignal<FolderSize | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [open, setOpen] = createSignal(false);
  const [anchor, setAnchor] = createSignal({ bottom: 0, right: 0 });
  let button: HTMLButtonElement | undefined;
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let focusOpened = false;

  const place = () => {
    if (!button) return;
    const r = button.getBoundingClientRect();
    const w = Math.min(288, window.innerWidth - 16);
    setAnchor({
      bottom: window.innerHeight - r.top + 4,
      right: Math.max(
        8,
        Math.min(window.innerWidth - r.right, window.innerWidth - 8 - w),
      ),
    });
  };

  const remote = isRemoteWorkspace();

  const poll = async () => {
    const gen = ++generation;
    try {
      if (remote) {
        const snapshot = props.spaceId
          ? await sysResourceSnapshot(props.spaceId)
          : null;
        if (disposed || gen !== generation) return;
        setScoped(snapshot);
        setUsage(snapshot ? scopedResourceUsage(snapshot) : null);
        setFolderSize(null);
        setError(null);
      } else {
        const [u, f] = await Promise.all([
          commands.sysResourceUsage(),
          untrack(isLocalFolder)
            ? commands.sysFolderSize(props.folder!)
            : Promise.resolve(null),
        ]);
        if (disposed || gen !== generation) return;
        setUsage(u);
        setFolderSize(f);
        setError(null);
      }
    } catch (e) {
      if (!disposed && gen === generation) setError(String(e));
    }
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      void poll().finally(schedule);
    }, 5000);
  };
  void Promise.resolve().then(poll).finally(schedule);
  onCleanup(() => {
    disposed = true;
    generation++;
    clearTimeout(timer);
  });

  const scopedDisk = () => {
    const d = scoped()?.disk;
    if (!d || d.totalBytes <= 0) return null;
    return { used: formatSize(d.usedBytes), total: formatSize(d.totalBytes) };
  };
  const scopedFolder = () => {
    const s = scoped();
    if (!s || s.folderBytes === null) return null;
    return `${s.folderBytes < 0 ? "≥ " : ""}${formatSize(Math.max(0, s.folderBytes))}${s.folderTruncated ? " (partial)" : ""}`;
  };

  // The bar names the explorer folder's disk, else the largest one.
  const barDisk = createMemo(() => {
    const disks = usage()?.disks ?? [];
    const disk = diskFor(props.folder, disks) ?? disks[0];
    return disk ? formatDisk(disk) : null;
  });
  const isLocalFolder = () => {
    const env = props.environment;
    return !props.folder || remote ? false : !env || env.kind === "local";
  };
  const shown = createMemo(() =>
    usage() ? formatResourceUsage(usage()!) : null,
  );
  const folderLabel = createMemo(() => {
    if (!props.folder) return "No folder";
    if (!isLocalFolder()) return "Folder size unavailable on remote host";
    const f = folderSize();
    return f ? formatFolderSize(f).size : "…";
  });

  return (
    <Show when={usage()}>
    <div
      class="relative shrink-0"
      onMouseEnter={() => {
        place();
        setOpen(true);
      }}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        ref={(el) => {
          button = el;
          el.addEventListener("blur", () => {
            focusOpened = false;
            setOpen(false);
          });
        }}
        type="button"
        aria-label="Host resources"
        aria-expanded={open() ? "true" : "false"}
        title={
          shown()
            ? `${shown()!.cpu.label} · ${shown()!.memory.label}`
            : "Host resources unavailable"
        }
        onClick={() => {
          if (focusOpened) {
            focusOpened = false;
            return;
          }
          const next = !open();
          if (next) place();
          setOpen(next);
        }}
        onFocus={() => {
          place();
          setOpen(true);
          focusOpened = true;
        }}
        class="flex h-6 shrink-0 cursor-default items-center gap-2 tabular-nums text-muted-foreground"
      >
        <Icon icon={DashboardSpeed01Icon} size={12} strokeWidth={2} />
        <Show when={!props.compact && shown()}>
          {(s) => (
            <>
              <span class={s().cpu.level === "busy" ? BUSY_TEXT : undefined}>
                {s().cpu.label}
              </span>
              <span class={s().memory.level === "busy" ? BUSY_TEXT : undefined}>
                {s().memory.label}
              </span>
              <Show when={barDisk()}>
                {(d) => (
                  <span class={d().level === "busy" ? BUSY_TEXT : undefined}>
                    {d().label}
                  </span>
                )}
              </Show>
            </>
          )}
        </Show>
      </button>
      <Show when={open()}>
        <Portal>
          <div
            role="dialog"
            aria-label="Resource usage"
            style={{
              bottom: `${anchor().bottom}px`,
              right: `${anchor().right}px`,
            }}
            class="fixed z-40 max-h-[min(70vh,320px)] w-72 max-w-[calc(100vw-16px)] overflow-y-auto rounded-xl border border-border bg-popover p-3 text-[11px] text-popover-foreground shadow-md"
          >
            <Show when={error()}>
              {(e) => <div class="text-destructive">Unavailable: {e()}</div>}
            </Show>
            <Show
              when={shown()}
              fallback={
                <Show when={!error()}>
                  <div class="text-muted-foreground">Loading…</div>
                </Show>
              }
            >
              {(s) => (
                <>
                  <div class="font-medium">
                    {remote ? "Host" : (s().host ?? "This host")}
                  </div>
                  <div class="mt-1">
                    {s().cpu.label} · {s().cpu.cores}
                    {s().load ? ` · load ${s().load}` : ""}
                  </div>
                  <div>
                    {s().memory.label} ({s().memory.used} of {s().memory.total})
                  </div>
                  <Show
                    when={remote}
                    fallback={
                      <>
                        <div class="text-muted-foreground">
                          Terax processes: {s().terax}
                        </div>
                        <div class="mt-2 space-y-0.5">
                          <For each={usage()?.disks ?? []}>
                            {(d) => {
                              const sd = formatDisk(d);
                              return (
                                <div>
                                  {sd.label} — {sd.percent}%
                                </div>
                              );
                            }}
                          </For>
                        </div>
                      </>
                    }
                  >
                    <Show when={scopedDisk()}>
                      {(d) => (
                        <div class="mt-1">
                          Space disk: {d().used} of {d().total}
                        </div>
                      )}
                    </Show>
                    <Show
                      when={scopedFolder()}
                      fallback={
                        <div class="mt-1 text-muted-foreground">
                          Space folder: —
                        </div>
                      }
                    >
                      {(f) => <div class="mt-1">Space folder: {f()}</div>}
                    </Show>
                  </Show>
                  <Show when={!remote}>
                    <div class="mt-2 border-t border-border/60 pt-2">
                      <div class="text-muted-foreground">
                        {props.folder ?? "Folder"}
                      </div>
                      <div>{folderLabel()}</div>
                      <Show when={isLocalFolder() && folderSize()}>
                        {(f) => (
                          <div class="text-muted-foreground">
                            {formatFolderSize(f()).detail}
                          </div>
                        )}
                      </Show>
                    </div>
                  </Show>
                </>
              )}
            </Show>
          </div>
        </Portal>
      </Show>
    </div>
    </Show>
  );
}
