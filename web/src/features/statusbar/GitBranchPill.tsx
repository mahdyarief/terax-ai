import { commands, type GitBranchEntry_Serialize, type ScmSummary_Serialize, type WorkspaceEnv } from "@/core/commands";
import { notifyRepositoryChanged } from "@/core/gitChanges";
import { Icon } from "@/ui/Icon";
import { MenuItem, MenuLabel, MenuSeparator } from "@/ui/menu-items";
import { DropdownMenu } from "@/ui/menu-popup";
import { gitBranchTitle, gitBranchView, newBranchName, switchableBranches } from "./lib/gitBranch";
import { Add01Icon, ArrowDown01Icon, ArrowUp01Icon, GitBranchIcon, SourceCodeIcon } from "@hugeicons/core-free-icons";
import { createMemo, createSignal, onCleanup, Show } from "solid-js";

/**
 * The repository's branch in the status bar. Clicking it switches to another
 * branch or creates one from HEAD.
 */
export function GitBranchPill(props: {
  summary?: ScmSummary_Serialize | null;
  workspace?: WorkspaceEnv | null;
  onError?(error: unknown): void;
  /** Remote /app/: label only, no popover and no branch commands (§7.3). */
  readOnly?: boolean;
  onOpenSourceControl?(): void;
}) {
  const view = createMemo(() => {
    const s = props.summary;
    return s ? gitBranchView(s) : null;
  });
  const [branches, setBranches] = createSignal<GitBranchEntry_Serialize[]>();
  const [branchError, setBranchError] = createSignal<string>();
  const [filter, setFilter] = createSignal("");
  let live = true;
  let request = 0;
  onCleanup(() => { live = false; });

  const openBranches = () => {
    const v = view();
    if (!v?.repoRoot) return;
    const id = ++request;
    setBranches(undefined);
    setBranchError(undefined);
    void commands.gitListBranches(v.repoRoot, props.workspace ?? null).then(
      (r) => { if (live && id === request) setBranches(r.branches); },
      (e) => { if (live && id === request) setBranchError(String(e)); },
    );
  };
  const checkout = (name: string) => {
    const v = view();
    if (!v?.repoRoot) return;
    void commands.gitCheckoutBranch(v.repoRoot, name, props.workspace ?? null).then(
      () => { if (live) notifyRepositoryChanged(v.repoRoot!, props.workspace ?? null); },
      (e) => { if (live) props.onError ? props.onError(e) : setBranchError(String(e)); },
    );
  };
  const shown = createMemo(() => {
    const list = switchableBranches(branches() ?? []);
    const f = filter().trim().toLowerCase();
    return f ? list.filter((b) => b.name.toLowerCase().includes(f)) : list;
  });
  const createName = createMemo(() => newBranchName(filter(), branches() ?? []));
  const label = (v: NonNullable<ReturnType<typeof gitBranchView>>) => (
    <>
      <Icon icon={GitBranchIcon} size={12} />
      <span class="max-w-28 truncate font-medium">{v.label}</span>
      <Show when={v.changed === null}>
        <span class="text-[10px]">…</span>
      </Show>
      <Show when={(v.changed ?? 0) > 0}>
        <span aria-label="dirty">*</span>
      </Show>
      <Show when={v.ahead === null || v.behind === null}>
        <span class="text-[10px] opacity-70">sync ?</span>
      </Show>
      <Show when={v.ahead !== null && (v.ahead ?? 0) > 0}>
        <span class="flex items-center text-[10px]"><Icon icon={ArrowUp01Icon} size={9} />{v.ahead}</span>
      </Show>
      <Show when={v.behind !== null && (v.behind ?? 0) > 0}>
        <span class="flex items-center text-[10px]"><Icon icon={ArrowDown01Icon} size={9} />{v.behind}</span>
      </Show>
      <Show when={v.detached}>
        <span class="rounded bg-muted px-1 text-[9px] uppercase">detached</span>
      </Show>
    </>
  );

  return (
    <Show when={view()} fallback={null}>
      {(v) => (
        <Show
          when={!props.readOnly}
          fallback={
            <span
              aria-label="Git branch"
              title={gitBranchTitle(v())}
              class="flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] text-muted-foreground"
            >
              {label(v())}
            </span>
          }
        >
        <DropdownMenu
          class="w-64" side="top"
          align="start"
          onOpen={openBranches}
          trigger={({ id, triggerId, open, toggle, onKeyDown }) => (
            <button
              id={triggerId} type="button" aria-haspopup="menu"
              aria-expanded={open() ? "true" : "false"}
              aria-controls={open() ? id : undefined}
              aria-label="Git branch"
              title={gitBranchTitle(v())}
              onClick={toggle} onKeyDown={onKeyDown}
              class="flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              {label(v())}
            </button>
          )}
        >
          {() => (
            <>
              <MenuLabel>Branch</MenuLabel>
              <div class="px-2 pb-1 text-[11px] text-muted-foreground" title={v().repoRoot ?? undefined}>{v().repoRoot ?? ""}</div>
              <input
                aria-label="Filter branches" placeholder="Switch branch, or name a new one"
                value={filter()} onInput={(e) => setFilter(e.currentTarget.value)}
                class="mx-2 mb-1 w-[calc(100%-1rem)] rounded border border-border bg-transparent px-2 py-1 text-xs"
              />
              <Show when={branchError()}>{(e) => <div class="px-3 py-2 text-[11px] text-destructive">{e()}</div>}</Show>
              <Show when={!branches() && !branchError()}>
                <div class="flex justify-center py-4">
                  <span class="h-4 w-4 animate-spin rounded-full border-2 border-muted-foreground border-t-transparent" />
                </div>
              </Show>
              <Show when={branches() && shown().length === 0 && !branchError()}>
                <div class="px-3 py-2 text-[11px] text-muted-foreground">No branch matches.</div>
              </Show>
              <Show when={branches()}>
                <fieldset aria-label="Local branches">
                  {shown().map((entry) => (
                    <MenuItem
                      kind="radio" checked={entry.isHead} disabled={entry.isHead}
                      class="cursor-pointer gap-2 text-[12px]"
                      onSelect={() => {
                        checkout(entry.name);
                      }}
                    >
                      <Icon icon={GitBranchIcon} size={13} />
                      <span class="min-w-0 flex-1 truncate">{entry.name}</span>
                    </MenuItem>
                  ))}
                </fieldset>
                <Show when={createName()}>
                  {(name) => (
                    <>
                      <MenuSeparator />
                      <MenuItem class="cursor-pointer gap-2 text-[12px]" onSelect={() => checkout(name())}>
                        <Icon icon={Add01Icon} size={13} />
                        <span class="truncate">Create branch <strong>{name()}</strong> from HEAD</span>
                      </MenuItem>
                    </>
                  )}
                </Show>
                <MenuLabel>Branches</MenuLabel>
              </Show>
              <MenuSeparator />
              <MenuItem class="cursor-pointer gap-2 text-[12px]" onSelect={() => { props.onOpenSourceControl?.(); }}>
                <Icon icon={SourceCodeIcon} size={13} />
                Open Source Control
              </MenuItem>
            </>
          )}
        </DropdownMenu>
        </Show>
      )}
    </Show>
  );
}
