import type { ScmSummary_Serialize, WorkspaceEnv } from "@/core/commands";
import { CwdBreadcrumb } from "@/features/statusbar/CwdBreadcrumb";
import { DevServersPill } from "@/features/statusbar/DevServersPill";
import { GitBranchPill } from "@/features/statusbar/GitBranchPill";
import { ResourceUsagePill } from "@/features/statusbar/ResourceUsagePill";
import { SshStatusPill, type SshStatus } from "@/features/statusbar/SshStatusPill";
import { WorkspaceEnvSelector } from "@/features/statusbar/WorkspaceEnvSelector";
import { Icon } from "@/ui/Icon";
import { Kbd } from "@/ui/kbd";
import { Alert02Icon, CancelCircleIcon } from "@hugeicons/core-free-icons";
import { IS_WINDOWS } from "@/core/platform";
import { type Element, lazy, Loading, Show } from "solid-js";

const PrivateBadge = lazy(() => import("./PrivateBadge"));

type Diagnostics = { errors: number; warnings: number };

export function StatusBar(props: {
  cwd: string | null;
  filePath?: string | null;
  home: string | null;
  onCd: (path: string) => void;
  showHidden?: boolean;
  environment?: WorkspaceEnv | null;
  onWorkspaceChange?: (env: WorkspaceEnv) => void;
  privateActive: boolean;
  /** Active space id, for scoped remote probes (§3.2). */
  spaceId?: string | null;
  diagnostics?: Diagnostics;
  lspStatus?: Element;
  agentControls?: Element;
  composerControls?: Element;
  /** Remote access pill, rendered first in the right cluster (§4.2). */
  remoteAccess?: Element;
  onOpenAi: () => void;
  aiShortcut?: string;
  /** Row 149: SCM summary for the active space/workspace (from I's wiring). */
  scmSummary?: ScmSummary_Serialize | null;
  /** Rows 161/162/189: dev-server URLs + SSH state (filtered by I/B). */
  devServers?: readonly (string | { port: number; url: string; host: string | null })[];
  sshStatus?: SshStatus | null;
  onOpenDevUrl?(url: string): void;
  onError?(error: unknown): void;
  /** /app/ on a phone: name chip, CPU, branch only (§8.2). */
  compact?: boolean;
  /** /app/: branch label only, no branch popover (§7.3). */
  gitReadOnly?: boolean;
  spaceName?: string | null;
}) {
  return (
    <footer
      class={`flex h-8 shrink-0 items-center justify-between gap-3 pl-3 pr-4 text-[11px]${props.compact ? " overflow-hidden" : ""}`}
    >
      <div class="flex min-w-0 flex-1 items-center gap-2">
        <Show when={!props.compact && IS_WINDOWS && props.onWorkspaceChange}>
          {(onSelect) => (
            <WorkspaceEnvSelector
              environment={props.environment}
              onSelect={(env) => onSelect()(env)}
            />
          )}
        </Show>
        <Show when={props.compact}>
          <span class="min-w-0 max-w-12 shrink-0 truncate font-medium" title={props.spaceName ?? undefined}>
            {props.spaceName ?? ""}
          </span>
        </Show>
        <Show when={!props.compact}>
          <div class="min-w-0 shrink">
            <CwdBreadcrumb
              cwd={props.cwd}
              filePath={props.filePath}
              home={props.home}
              showHidden={props.showHidden}
              environment={props.environment}
              onCd={props.onCd}
            />
          </div>
        </Show>
        <Show when={props.scmSummary}>
          {(summary) => (
            <GitBranchPill
              summary={summary()}
              workspace={props.environment}
              onError={props.onError}
              readOnly={props.gitReadOnly}
            />
          )}
        </Show>
        <ResourceUsagePill
          folder={props.cwd}
          environment={props.environment}
          spaceId={props.spaceId}
          compact={props.compact}
        />
        <Show when={!props.compact}>
          <DevServersPill devServers={props.devServers} onOpenUrl={props.onOpenDevUrl} onError={props.onError} />
          <SshStatusPill status={props.sshStatus} onError={props.onError} />
          {props.lspStatus}
          <Show when={props.diagnostics}>
            {(counts) => <DiagnosticsBadge counts={counts()} />}
          </Show>
          <Show when={props.privateActive}>
            <Loading>
              <PrivateBadge />
            </Loading>
          </Show>
        </Show>
      </div>
      <div class="flex shrink-0 items-center gap-1.5">
        {props.remoteAccess}
        {props.agentControls}
        {props.composerControls ?? (
          <button
            type="button"
            onClick={() => props.onOpenAi()}
            class="flex h-6 items-center gap-1.5 rounded-md border border-border/60 bg-card px-2 text-xs text-muted-foreground transition-colors hover:border-border hover:bg-accent hover:text-foreground animate-in slide-in-from-top-2 duration-200 ease-out"
            title="Open AI agent"
          >
            <span>Open AI agent</span>
            <Show when={props.aiShortcut}>
              <Kbd class="h-4 min-w-4 px-1">{props.aiShortcut}</Kbd>
            </Show>
          </button>
        )}
      </div>
    </footer>
  );
}

function DiagnosticsBadge(props: { counts: Diagnostics }) {
  return (
    <Show when={props.counts.errors || props.counts.warnings}>
      <span class="terax-pill-in flex shrink-0 cursor-default items-center gap-2 text-[10.5px] font-medium tabular-nums">
        <Show when={props.counts.errors > 0}>
          <span class="flex items-center gap-0.5 text-destructive">
            <Icon icon={CancelCircleIcon} size={11} strokeWidth={2} />
            {props.counts.errors}
            <span class="sr-only"> errors</span>
          </span>
        </Show>
        <Show when={props.counts.warnings > 0}>
          <span class="flex items-center gap-0.5 text-amber-700 dark:text-amber-400">
            <Icon icon={Alert02Icon} size={11} strokeWidth={2} />
            {props.counts.warnings}
            <span class="sr-only"> warnings</span>
          </span>
        </Show>
      </span>
    </Show>
  );
}
