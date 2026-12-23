import { commands } from "@/core/commands";
import {
  AGENT_ICON_KEYS,
  AGENT_INTEGRATIONS,
  type AgentIntegration,
  type AgentProfile,
  addCustomAgent,
  agentSettings,
  builtinAgent,
  canAddCustomAgent,
  canChangeAgents,
  checkAgentCommand,
  connectAgentSettings,
  isAgentOption,
  MANUAL_BRIEF,
  moveAgent,
  newCustomAgentId,
  removeCustomAgent,
  resetAgent,
  resolveAgentProfiles,
  saveAgentSettings,
  updateAgent,
  validateAgentLabel,
  validateAgentLaunchCommand,
} from "@/features/agents";
import {
  AUTO_BRIEF,
  namesFreebuff,
  startsFreebuff,
} from "@/features/agents/lib/profiles";
import { AgentGlyph } from "@/features/tabs/tabPresentation";
import { Button } from "@/ui/button";
import { Dialog } from "@/ui/dialog";
import { Icon } from "@/ui/Icon";
import { Input } from "@/ui/input";
import { Select } from "@/ui/select";
import { Switch } from "@/ui/switch";
import {
  Add01Icon,
  ArrowDown01Icon,
  ArrowUp01Icon,
  Delete02Icon,
  Edit02Icon,
  Refresh01Icon,
} from "@hugeicons/core-free-icons";
import {
  createMemo,
  createSignal,
  createUniqueId,
  type Element,
  For,
  onSettled,
  Show,
} from "solid-js";
import { SectionHeader } from "./form";

const NO_INTEGRATION = "none";
const FREEBUFF_NOTE =
  "You paste the task yourself: Freebuff takes no task from other programs and may block your account.";
const AUTOMATIC_NOTE =
  "Do not use this for Freebuff, also not through another command: your account may be blocked.";

type BriefChoice = "automatic" | "argument" | "flag" | "manual";

const BRIEFS: { value: BriefChoice; label: string }[] = [
  { value: "automatic", label: "Automatic: Terax types it in" },
  { value: "argument", label: "With the start command" },
  { value: "flag", label: "After an option" },
  { value: "manual", label: "By hand" },
];

const BRIEF_HELP: Record<BriefChoice, string> = {
  automatic:
    "Terax pastes the task once the agent is ready, and presses Enter only when it sees the text.",
  argument: "Most reliable. The task is added to the end of the command.",
  flag: "Most reliable. For agents that take the task after an option such as --prompt.",
  manual: "Terax shows the task; you paste it and press Enter.",
};

/** "local", "wsl:<distro>" or "ssh:<host>", shown by name. */
function workspaceName(key: string) {
  if (key === "local") return "This computer";
  const [kind, ...rest] = key.split(":");
  const name = rest.join(":");
  return kind === "wsl"
    ? `WSL: ${name}`
    : kind === "ssh"
      ? `SSH: ${name}`
      : key;
}

/**
 * The CLI agents the launcher offers. Each is a command Terax types into a
 * new terminal, so aliases, flags and the shell's PATH all apply.
 */
export function CliAgentsSection() {
  connectAgentSettings();
  // Agent commands run on the host; a paired device needs full access to change them.
  const readOnly = !canChangeAgents();
  const agents = createMemo(() => resolveAgentProfiles(agentSettings()));
  const [editing, setEditing] = createSignal<AgentProfile | null>(null);
  const save = saveAgentSettings;
  return (
    <div class="flex flex-col gap-7">
      <SectionHeader
        title="CLI Agents"
        description="Agents the launcher starts in a new terminal. Turn them on or off, change their commands, or add your own."
      />
      <Show when={readOnly}>
        <p role="note" class="text-[11px] text-muted-foreground">
          This device needs full access to change agents. Set it on the computer
          running Terax.
        </p>
      </Show>
      <section class="flex flex-col gap-2">
        <div class="flex items-center justify-between">
          <span class="text-[11px] font-medium tracking-tight text-muted-foreground">
            Agents
          </span>
          <Button
            size="sm"
            variant="outline"
            class="h-7 gap-1.5 px-2 text-[11px]"
            disabled={
              readOnly ||
              agentSettings().builtins.length === 0 ||
              !canAddCustomAgent(agentSettings())
            }
            onClick={() =>
              setEditing({
                id: newCustomAgentId(),
                label: "",
                command: "",
                enabled: true,
                integration: null,
                icon: "agent",
                brief: AUTO_BRIEF,
                modelFlag: null,
                workspaceCommands: {},
                builtin: false,
              })
            }
          >
            <Icon icon={Add01Icon} size={12} strokeWidth={1.75} />
            Add agent
          </Button>
        </div>
        <ul class="flex flex-col gap-1.5">
          <For each={agents()}>
            {(agent, i) => (
              <AgentRow
                agent={agent}
                readOnly={readOnly}
                first={i() === 0}
                last={i() === agents().length - 1}
                changed={
                  agent.builtin &&
                  agentSettings().overrides[agent.id] !== undefined
                }
                onToggle={(enabled) =>
                  save(updateAgent(agentSettings(), agent.id, { enabled }))
                }
                onMove={(by) => save(moveAgent(agentSettings(), agent.id, by))}
                onEdit={() => setEditing(agent)}
                onReset={() => save(resetAgent(agentSettings(), agent.id))}
                onDelete={() =>
                  save(removeCustomAgent(agentSettings(), agent.id))
                }
              />
            )}
          </For>
        </ul>
        <p class="text-[10.5px] leading-relaxed text-muted-foreground">
          Commands run in your shell as if you typed them. Integration installs
          that CLI's hooks, so its turns raise notifications and show on the
          tab; pick it for a wrapper of that CLI, such as{" "}
          <code class="font-mono">ccr code</code> for Claude Code.
        </p>
      </section>
      <Show when={editing()} keyed>
        {(agent) => {
          const isNew = !agents().some((a) => a.id === agent.id);
          return (
            <AgentDialog
              agent={agent}
              isNew={isNew}
              onClose={() => setEditing(null)}
              onSave={(next) => {
                const settings = agentSettings();
                save(
                  isNew
                    ? addCustomAgent(settings, {
                        id: next.id,
                        label: next.label,
                        command: next.command,
                        enabled: true,
                        integration: next.integration,
                        icon: next.icon,
                        brief: next.brief,
                        modelFlag: next.modelFlag,
                        workspaceCommands: next.workspaceCommands,
                      })
                    : updateAgent(settings, next.id, {
                        label: next.label,
                        command: next.command,
                        brief: next.brief,
                        modelFlag: next.modelFlag,
                        workspaceCommands: next.workspaceCommands,
                        ...(next.builtin
                          ? {}
                          : { integration: next.integration, icon: next.icon }),
                      }),
                );
                setEditing(null);
              }}
            />
          );
        }}
      </Show>
    </div>
  );
}

function IconButton(props: {
  label: string;
  icon: typeof Edit02Icon;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <Button
      type="button"
      size="icon"
      variant="ghost"
      class={[
        "size-7 text-muted-foreground",
        props.danger && "hover:text-destructive",
      ]}
      onClick={props.onClick}
      disabled={props.disabled}
      title={props.label}
      aria-label={props.label}
    >
      <Icon icon={props.icon} size={12} strokeWidth={1.75} />
    </Button>
  );
}

function AgentRow(props: {
  agent: AgentProfile;
  readOnly: boolean;
  first: boolean;
  last: boolean;
  changed: boolean;
  onToggle: (enabled: boolean) => void;
  onMove: (by: -1 | 1) => void;
  onEdit: () => void;
  onReset: () => void;
  onDelete: () => void;
}) {
  const integration = () =>
    AGENT_INTEGRATIONS.find((i) => i.id === props.agent.integration);
  const [found, setFound] = createSignal<boolean | null>(null);
  onSettled(() => {
    void checkAgentCommand(props.agent.command, { kind: "local" }).then(
      setFound,
    );
  });
  const workspaces = () => Object.keys(props.agent.workspaceCommands);
  return (
    <li
      class={[
        "flex items-center gap-2 rounded-lg border border-border/60 bg-card/60 px-3 py-2",
        !props.agent.enabled && "opacity-60",
      ]}
    >
      <div class="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted/40">
        <AgentGlyph agent={props.agent.icon} size={14} />
      </div>
      <div class="flex min-w-0 flex-1 flex-col">
        <span class="flex items-center gap-1.5 text-[12px] font-medium">
          <span class="truncate">{props.agent.label}</span>
          <Show when={props.agent.builtin}>
            <span class="rounded bg-muted/50 px-1 py-0.5 text-[9px] tracking-wide text-muted-foreground uppercase">
              Built-in
            </span>
          </Show>
          <Show when={integration()}>
            {(i) => (
              <span
                class="rounded bg-primary/10 px-1 py-0.5 text-[9px] tracking-wide text-primary uppercase"
                title={`${i().label} hooks: notifications and tab state`}
              >
                Hooks
              </span>
            )}
          </Show>
        </span>
        <span class="flex min-w-0 items-center gap-1.5 text-[10.5px] text-muted-foreground">
          <code class="truncate font-mono">{props.agent.command}</code>
          <Show when={found() === false}>
            <span
              class="shrink-0 text-amber-600 dark:text-amber-400"
              title="Not on PATH on this computer. An alias, or a command used only in WSL or over SSH, still works."
            >
              not found
            </span>
          </Show>
          <Show when={workspaces().length > 0}>
            <span
              class="shrink-0"
              title={workspaces().map(workspaceName).join(", ")}
            >
              +{workspaces().length}{" "}
              {workspaces().length === 1 ? "workspace" : "workspaces"}
            </span>
          </Show>
        </span>
      </div>
      <IconButton
        label="Move up"
        icon={ArrowUp01Icon}
        onClick={() => props.onMove(-1)}
        disabled={props.readOnly || props.first}
      />
      <IconButton
        label="Move down"
        icon={ArrowDown01Icon}
        onClick={() => props.onMove(1)}
        disabled={props.readOnly || props.last}
      />
      <IconButton
        label="Edit"
        icon={Edit02Icon}
        onClick={props.onEdit}
        disabled={props.readOnly}
      />
      <Show
        when={props.agent.builtin}
        fallback={
          <IconButton
            label="Delete"
            icon={Delete02Icon}
            onClick={props.onDelete}
            disabled={props.readOnly}
            danger
          />
        }
      >
        <IconButton
          label={`Reset to ${builtinAgent(agentSettings(), props.agent.id)?.command ?? "default"}`}
          icon={Refresh01Icon}
          onClick={props.onReset}
          disabled={props.readOnly || !props.changed}
        />
      </Show>
      <Switch
        checked={props.agent.enabled}
        disabled={props.readOnly}
        onCheckedChange={props.onToggle}
        aria-label={`Show ${props.agent.label} in the launcher`}
      />
    </li>
  );
}

function FieldLabel(props: { children: Element }) {
  return (
    <span class="text-[11px] font-medium tracking-tight text-muted-foreground">
      {props.children}
    </span>
  );
}

function AgentDialog(props: {
  agent: AgentProfile;
  isNew: boolean;
  onClose: () => void;
  onSave: (agent: AgentProfile) => void;
}) {
  const [draft, setDraft] = createSignal<AgentProfile>(props.agent);
  const label = () => validateAgentLabel(draft().label);
  const command = () => validateAgentLaunchCommand(draft().command);
  const workspaceCommands = () =>
    Object.entries(draft().workspaceCommands).map(
      ([key, value]) => [key, validateAgentLaunchCommand(value)] as const,
    );
  const briefFlag = () => {
    const b = draft().brief;
    return b.kind === "flag" ? b.flag : null;
  };
  const briefOk = () => {
    const flag = briefFlag();
    return flag === null || isAgentOption(flag.trim());
  };
  const modelOk = () => {
    const flag = draft().modelFlag?.trim();
    return !flag || isAgentOption(flag);
  };
  const helpId = createUniqueId();
  const isFreebuff = () => startsFreebuff(draft());
  const briefChoice = (): BriefChoice => {
    const brief = draft().brief;
    if (brief.kind === "manual" && brief.auto === true) return "automatic";
    return brief.kind;
  };
  const changeBrief = (choice: BriefChoice) => {
    if (choice === "automatic") setDraft({ ...draft(), brief: AUTO_BRIEF });
    else if (choice === "manual") setDraft({ ...draft(), brief: MANUAL_BRIEF });
    else if (choice === "argument")
      setDraft({ ...draft(), brief: { kind: "argument" } });
    else
      setDraft({
        ...draft(),
        brief: { kind: "flag", flag: briefFlag() ?? "--prompt" },
      });
  };
  const canSave = () =>
    label().ok &&
    command().ok &&
    (isFreebuff() || (briefOk() && modelOk())) &&
    workspaceCommands().every(([, c]) => c.ok);
  // A built-in agent keeps its own icon and hooks.
  const fixed = () => draft().builtin;
  const commandError = () => {
    const c = command();
    return draft().command !== "" && !c.ok ? c.error : null;
  };
  return (
    <Dialog
      class="max-w-lg"
      titleClass="text-[14px]"
      title={props.isNew ? "Add agent" : `Edit ${props.agent.label || "agent"}`}
      onDismiss={props.onClose}
    >
      <form
        class="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          const l = label();
          const c = command();
          if (!canSave() || !l.ok || !c.ok) return;
          props.onSave({
            ...draft(),
            label: l.label,
            command: c.command,
            brief: isFreebuff()
              ? MANUAL_BRIEF
              : briefFlag() === null
                ? draft().brief
                : { kind: "flag", flag: briefFlag()?.trim() ?? "" },
            modelFlag: isFreebuff() ? null : draft().modelFlag?.trim() || null,
            workspaceCommands: Object.fromEntries(
              workspaceCommands().flatMap(([key, v]) =>
                v.ok ? [[key, v.command]] : [],
              ),
            ),
          });
        }}
      >
        <Show when={!fixed()}>
          <div class="flex flex-col gap-1">
            <FieldLabel>Icon</FieldLabel>
            <div class="flex flex-wrap gap-1">
              <For each={AGENT_ICON_KEYS}>
                {(key) => (
                  <button
                    type="button"
                    title={key}
                    aria-pressed={draft().icon === key ? "true" : "false"}
                    onClick={() => setDraft({ ...draft(), icon: key })}
                    class={[
                      "flex size-7 items-center justify-center rounded-md border transition-colors",
                      draft().icon === key
                        ? "border-foreground/40 bg-accent"
                        : "border-border/60 hover:bg-accent/40",
                    ]}
                  >
                    <AgentGlyph agent={key} size={13} />
                  </button>
                )}
              </For>
            </div>
          </div>
        </Show>
        <div class="flex flex-col gap-1">
          <FieldLabel>Name</FieldLabel>
          <Input
            value={draft().label}
            onInput={(e) =>
              setDraft({ ...draft(), label: e.currentTarget.value })
            }
            placeholder="e.g. Aider"
            class="h-8 text-[12px]"
            autofocus
          />
        </div>
        <div class="flex flex-col gap-1">
          <FieldLabel>Start command</FieldLabel>
          <Input
            value={draft().command}
            onInput={(e) =>
              setDraft({ ...draft(), command: e.currentTarget.value })
            }
            placeholder="e.g. aider --model sonnet"
            spellcheck={false}
            autocapitalize="off"
            autocorrect="off"
            aria-invalid={commandError() ? "true" : undefined}
            class="h-8 font-mono text-[12px]"
          />
          <span
            class={[
              "text-[10.5px]",
              commandError() ? "text-destructive" : "text-muted-foreground",
            ]}
          >
            {commandError() ??
              "Typed into a new terminal; aliases and flags work."}
          </span>
          <span class="text-[10.5px] text-muted-foreground">
            Paired devices with full app access can read commands, so do not put
            passwords or keys in them.
          </span>
        </div>
        <Show
          when={!isFreebuff()}
          fallback={
            <div class="flex flex-col gap-1">
              <FieldLabel>How the task is given</FieldLabel>
              <p class="break-words text-[10.5px] text-muted-foreground">
                {FREEBUFF_NOTE}
              </p>
            </div>
          }
        >
          <div class="flex flex-col gap-1">
            <FieldLabel>How the task is given</FieldLabel>
            <div class="flex flex-wrap items-center gap-1.5">
              <Select<BriefChoice>
                label="How the task is given"
                describedBy={helpId}
                value={briefChoice()}
                options={BRIEFS}
                onChange={changeBrief}
                class="pointer-coarse:min-h-11 h-8 w-48 max-w-full text-[12px]"
                itemClass="text-[12px]"
              />
              <Show when={briefFlag() !== null}>
                <Input
                  value={briefFlag() ?? ""}
                  onInput={(e) =>
                    setDraft({
                      ...draft(),
                      brief: { kind: "flag", flag: e.currentTarget.value },
                    })
                  }
                  placeholder="--prompt"
                  spellcheck={false}
                  autocapitalize="off"
                  autocorrect="off"
                  aria-label="Task option"
                  aria-invalid={briefOk() ? undefined : "true"}
                  class="h-8 min-w-32 flex-1 font-mono text-[12px]"
                />
              </Show>
            </div>
            <p
              id={helpId}
              class="break-words text-[10.5px] text-muted-foreground"
            >
              {BRIEF_HELP[briefChoice()]}
            </p>
            <Show when={!briefOk()}>
              <span class="break-words text-[10.5px] text-destructive">
                Enter one option, such as --prompt.
              </span>
            </Show>
            <Show
              when={Object.values(draft().workspaceCommands).some(
                namesFreebuff,
              )}
            >
              <p class="break-words text-[10.5px] text-muted-foreground">
                Where a workspace command starts Freebuff: {FREEBUFF_NOTE}
              </p>
            </Show>
            <Show when={!draft().builtin && briefChoice() === "automatic"}>
              <p class="break-words text-[10.5px] text-amber-600 dark:text-amber-400">
                {AUTOMATIC_NOTE}
              </p>
            </Show>
          </div>
          <div class="flex flex-col gap-1">
            <FieldLabel>Model option</FieldLabel>
            <Input
              value={draft().modelFlag ?? ""}
              onInput={(e) =>
                setDraft({ ...draft(), modelFlag: e.currentTarget.value })
              }
              placeholder="None"
              spellcheck={false}
              autocapitalize="off"
              autocorrect="off"
              aria-label="Model option"
              aria-invalid={modelOk() ? undefined : "true"}
              class="h-8 font-mono text-[12px]"
            />
            <span
              class={[
                "text-[10.5px]",
                modelOk() ? "text-muted-foreground" : "text-destructive",
              ]}
            >
              {modelOk()
                ? "The option that takes a model name, such as --model. Leave empty if the agent has none."
                : "Enter one option, such as --model."}
            </span>
          </div>
        </Show>
        <WorkspaceCommandsField
          value={draft().workspaceCommands}
          fallback={draft().command}
          onChange={(next) => setDraft({ ...draft(), workspaceCommands: next })}
        />
        <Show when={!fixed()}>
          <div class="flex flex-col gap-1">
            <FieldLabel>Integration</FieldLabel>
            <Select<string>
              label="Integration"
              value={draft().integration ?? NO_INTEGRATION}
              options={[
                { value: NO_INTEGRATION, label: "None" },
                ...AGENT_INTEGRATIONS.map((i) => ({
                  value: i.id as string,
                  label: `Works like ${i.label}`,
                })),
              ]}
              onChange={(value) =>
                setDraft({
                  ...draft(),
                  integration:
                    value === NO_INTEGRATION
                      ? null
                      : (value as AgentIntegration),
                })
              }
              class="h-8 w-full text-[12px]"
              itemClass="text-[12px]"
            />
            <span class="text-[10.5px] text-muted-foreground">
              Installs that CLI's hooks before launching, for notifications and
              tab state.
            </span>
          </div>
        </Show>
        <div class="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
            onClick={props.onClose}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            size="sm"
            class="pointer-coarse:min-h-11 pointer-coarse:min-w-11"
            disabled={!canSave()}
          >
            {props.isNew ? "Add" : "Save"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function WorkspaceCommandsField(props: {
  value: Record<string, string>;
  fallback: string;
  onChange: (next: Record<string, string>) => void;
}) {
  const [known, setKnown] = createSignal<string[]>(["local"]);
  onSettled(() => {
    void Promise.all([
      commands
        .wslListDistros()
        .then((d) => d.map((x) => `wsl:${x.name}`))
        .catch(() => [] as string[]),
      commands
        .remoteSshHosts()
        .then((h) => h.map((x) => `ssh:${x}`))
        .catch(() => [] as string[]),
    ]).then(([wsl, ssh]) => setKnown(["local", ...wsl, ...ssh]));
  });
  const free = () => known().filter((key) => !(key in props.value));
  const [pick, setPick] = createSignal("");
  const chosen = () => (free().includes(pick()) ? pick() : (free()[0] ?? ""));
  return (
    <div class="flex flex-col gap-1">
      <FieldLabel>Per-workspace commands</FieldLabel>
      <For each={Object.entries(props.value)}>
        {([key, command]) => (
          <div class="flex items-center gap-1.5">
            <span
              class="w-32 shrink-0 truncate text-[11px] text-muted-foreground"
              title={workspaceName(key)}
            >
              {workspaceName(key)}
            </span>
            <Input
              value={command}
              onInput={(e) =>
                props.onChange({ ...props.value, [key]: e.currentTarget.value })
              }
              spellcheck={false}
              autocapitalize="off"
              autocorrect="off"
              aria-invalid={
                validateAgentLaunchCommand(command).ok ? undefined : "true"
              }
              aria-label={`Command in ${workspaceName(key)}`}
              class="h-7 font-mono text-[11.5px]"
            />
            <IconButton
              label={`Use the start command in ${workspaceName(key)}`}
              icon={Delete02Icon}
              danger
              onClick={() => {
                const next = { ...props.value };
                delete next[key];
                props.onChange(next);
              }}
            />
          </div>
        )}
      </For>
      <Show when={free().length > 0}>
        <div class="flex items-center gap-1.5">
          <Select<string>
            label="Workspace"
            value={chosen()}
            options={free().map((key) => ({
              value: key,
              label: workspaceName(key),
            }))}
            onChange={setPick}
            class="h-7 w-48 text-[11.5px]"
            itemClass="text-[11.5px]"
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            class="h-7 gap-1 px-2 text-[11px]"
            disabled={!chosen()}
            onClick={() =>
              props.onChange({ ...props.value, [chosen()]: props.fallback })
            }
          >
            <Icon icon={Add01Icon} size={11} strokeWidth={1.75} />
            Add
          </Button>
        </div>
      </Show>
      <span class="text-[10.5px] text-muted-foreground">
        A different command where the CLI is installed elsewhere, such as a
        server where it lives in <code class="font-mono">~/.local/bin</code>.
        Other workspaces use the start command.
      </span>
    </div>
  );
}
