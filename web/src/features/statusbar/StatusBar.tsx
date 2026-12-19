import type { ScmSummary_Serialize, WorkspaceEnv } from "@/core/commands";
import { IS_WINDOWS } from "@/core/platform";
import { CwdBreadcrumb } from "@/features/statusbar/CwdBreadcrumb";
import { DevServersPill } from "@/features/statusbar/DevServersPill";
import { GitBranchPill } from "@/features/statusbar/GitBranchPill";
import { ResourceUsagePill } from "@/features/statusbar/ResourceUsagePill";
import {
  type SshStatus,
  SshStatusPill,
} from "@/features/statusbar/SshStatusPill";
import { WorkspaceEnvSelector } from "@/features/statusbar/WorkspaceEnvSelector";
import { Icon } from "@/ui/Icon";
import { Kbd } from "@/ui/kbd";
import {
  Alert02Icon,
  BrainIcon,
  CancelCircleIcon,
} from "@hugeicons/core-free-icons";
import { type Element, Loading, lazy, Show } from "solid-js";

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
  devServers?: readonly (
    | string
    | { port: number; url: string; host: string | null }
  )[];
  sshStatus?: SshStatus | null;
  onOpenDevUrl?(url: string): void;
  onError?(error: unknown): void;
  /** /app/ on a phone: name chip, CPU, branch only (§8.2). */
  compact?: boolean;
  /** /app/: branch label only, no branch popover (§7.3). */
  gitReadOnly?: boolean;
  spaceName?: string | null;
  /** The SSH connections item, first on the left. */
  sshItems?: Element;
  /** Settings > General: resource usage in the status bar. */
  showResources?: boolean;
  /** Folder open in the explorer (storage figures). */
  explorerFolder?: string | null;
}) {
  return (
    <footer
      class="flex shrink-0 items-center justify-between gap-3 pl-3 pr-4 text-[11px]"
      // The bar stays 2rem tall above the home indicator, not squeezed into it.
      style={{
        height: "calc(2rem + env(safe-area-inset-bottom))",
        "padding-bottom": "env(safe-area-inset-bottom)",
      }}
    >
      <div class="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
        <Show when={IS_WINDOWS && props.onWorkspaceChange}>
          {(onSelect) => (
            <WorkspaceEnvSelector
              environment={props.environment}
              onSelect={(env) => onSelect()(env)}
            />
          )}
        </Show>
        {props.sshItems}
        <CwdBreadcrumb
          cwd={props.cwd}
          filePath={props.filePath}
          home={props.home}
          showHidden={props.showHidden}
          environment={props.environment}
          onCd={props.onCd}
        />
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
        <DevServersPill
          devServers={props.devServers}
          onOpenUrl={props.onOpenDevUrl}
          onError={props.onError}
        />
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
      </div>
      <div class="flex shrink-0 items-center gap-1.5">
        {/* The switcher goes first and never yields space to the others. */}
        {props.remoteAccess}
        <Show when={props.showResources ?? true}>
          <ResourceUsagePill
            folder={props.explorerFolder ?? props.cwd}
            environment={props.environment}
            compact={props.compact}
          />
        </Show>
        {props.agentControls}
        {props.composerControls ?? (
          <button
            type="button"
            onClick={() => props.onOpenAi()}
            class="flex h-6 items-center gap-1.5 rounded-md border border-border/60 bg-card px-2 text-xs text-muted-foreground transition-colors hover:border-border hover:bg-accent hover:text-foreground animate-in slide-in-from-top-2 duration-200 ease-out"
            title="Open AI agent"
            aria-label={props.compact ? "Open AI agent" : undefined}
          >
            <Show
              when={!props.compact}
              fallback={<Icon icon={BrainIcon} size={13} strokeWidth={1.8} />}
            >
              <span>Open AI agent</span>
              <Show when={props.aiShortcut}>
                <Kbd class="h-4 min-w-4 px-1">{props.aiShortcut}</Kbd>
              </Show>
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
