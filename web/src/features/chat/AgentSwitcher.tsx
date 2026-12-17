import { commands } from "@/core/commands";
import { Icon } from "@/ui/Icon";
import { Button } from "@/ui/button";
import { DropdownMenu } from "@/ui/menu-popup";
import { MenuItem, MenuSeparator } from "@/ui/menu-items";
import { cn } from "@/core/utils";
import { AbsoluteIcon, ArrowDown01Icon, CodeIcon, PaintBrush04Icon, PencilEdit02Icon, Settings01Icon, ShieldUserIcon, SparklesIcon, Tick02Icon } from "@hugeicons/core-free-icons";
import { createSignal, For, Show } from "solid-js";
import { BUILTIN_AGENTS, type Agent, findAgent } from "./lib/agents";

const profileIcons: Record<string, typeof CodeIcon> = {
  coder: CodeIcon,
  architect: AbsoluteIcon,
  reviewer: PencilEdit02Icon,
  security: ShieldUserIcon,
  designer: PaintBrush04Icon,
  spark: SparklesIcon,
};

export function AgentSwitcher(props: { isMiniWindow?: boolean }) {
  const [activeId, setActiveId] = createSignal(BUILTIN_AGENTS[0].id);
  const [customAgents] = createSignal<Agent[]>([]);
  const all = () => [...BUILTIN_AGENTS, ...customAgents()];
  const active = () => findAgent(all(), activeId());
  const builtIn = () => all().filter((a) => a.builtIn);
  const custom = () => all().filter((a) => !a.builtIn);
  const ActiveIcon = () => profileIcons[active().icon] ?? SparklesIcon;

  return (
    <DropdownMenu
      label="Agent"
      side="top"
      align="start"
      trigger={({ id, triggerId, open, toggle, onKeyDown }) => (
        <Button
          type="button"
          size="xs"
          variant="outline"
          class={cn(
            !props.isMiniWindow
              ? "flex h-6 items-center gap-1 rounded-md border border-border/60 bg-card px-1.5 text-[10.5px] text-muted-foreground transition-colors hover:border-border hover:bg-accent hover:text-foreground"
              : "text-xs mr-1",
          )}
          title={`Agent: ${active().name}`}
          id={triggerId}
          aria-haspopup="menu"
          aria-controls={id}
          aria-expanded={open() ? "true" : "false"}
          onKeyDown={onKeyDown}
          onClick={toggle}
        >
          <Icon icon={ActiveIcon()} size={11} strokeWidth={1.75} />
          <span class="max-w-[7rem] truncate">{active().name}</span>
          <Icon icon={ArrowDown01Icon} size={10} strokeWidth={2} class="opacity-70" />
        </Button>
      )}
    >
      {() => (
        <>
          <div class="px-2 pt-1.5 pb-1 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
            Built-in
          </div>
          <For each={builtIn()}>
            {(a) => {
              const IconComp = profileIcons[a.icon] ?? SparklesIcon;
              return (
                <MenuItem
                  class={cn(
                    "flex items-start gap-2 pr-2 text-[12px]",
                    a.id === activeId() && "bg-accent/40",
                  )}
                  onSelect={() => setActiveId(a.id)}
                >
                  <Icon icon={IconComp} size={13} strokeWidth={1.75} class={cn("mt-0.5", a.id === activeId() ? "text-foreground" : "text-muted-foreground")} />
                  <span class="flex min-w-0 flex-1 flex-col">
                    <span>{a.name}</span>
                    <span class="line-clamp-1 text-[10.5px] text-muted-foreground">
                      {a.description}
                    </span>
                  </span>
                  <Show when={a.id === activeId()}>
                    <Icon icon={Tick02Icon} size={12} strokeWidth={2} class="mt-0.5 shrink-0 text-foreground" />
                  </Show>
                </MenuItem>
              );
            }}
          </For>
          <Show when={custom().length > 0}>
            <MenuSeparator />
              <div class="px-2 pt-1 pb-1 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
                Custom
              </div>
              <For each={custom()}>
                {(a) => (
                  <MenuItem
                    class={cn("flex items-start gap-2 text-[12px]", a.id === activeId() && "bg-accent/40")}
                    onSelect={() => setActiveId(a.id)}
                  >
                    <Icon icon={profileIcons[a.icon] ?? SparklesIcon} size={13} strokeWidth={1.75} class="mt-0.5 text-muted-foreground" />
                    <span class="flex min-w-0 flex-1 flex-col">
                      <span class="truncate">{a.name}</span>
                      <Show when={a.description}>
                        <span class="line-clamp-1 text-[10.5px] text-muted-foreground">
                          {a.description}
                        </span>
                      </Show>
                    </span>
                    <Show when={a.id === activeId()}>
                      <Icon icon={Tick02Icon} size={12} strokeWidth={2} class="mt-0.5 shrink-0 text-foreground" />
                    </Show>
                  </MenuItem>
                )}
              </For>
          </Show>
          <MenuSeparator />
          <MenuItem
            class="gap-2 text-xs text-muted-foreground"
            onSelect={() => void commands.openSettingsWindow("agents")}
          >
            <Icon icon={Settings01Icon} size={12} strokeWidth={1.75} />
            Manage agents…
          </MenuItem>
        </>
      )}
    </DropdownMenu>
  );
}

export { profileIcons as AGENT_ICONS };
