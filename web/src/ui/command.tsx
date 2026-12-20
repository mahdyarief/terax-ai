import { cn } from "@/core/utils";
import { Icon } from "@/ui/Icon";
import type { JSX } from "@solidjs/web";
import { SearchIcon } from "@hugeicons/core-free-icons";
import { omit } from "solid-js";

export const commandHeadingClass =
  "px-3 py-2 text-xs font-medium text-muted-foreground";
export const commandItemClass =
  "relative flex w-full cursor-default items-center gap-2 rounded-3xl px-3 py-2 text-left text-sm font-medium outline-hidden select-none [&_svg]:size-4 [&_svg]:shrink-0";

/** The search field on top of a list of commands, branches or hosts. */
export function CommandInput(props: JSX.IntrinsicElements["input"]) {
  return (
    <div class="p-1 pb-0">
      <div class="flex h-9 w-full items-center rounded-4xl border border-transparent bg-input/50 pl-3">
        <Icon
          icon={SearchIcon}
          strokeWidth={2}
          class="size-4 shrink-0 opacity-50"
        />
        <input
          {...omit(props, "class")}
          class={cn("w-full min-w-0 bg-transparent text-sm outline-hidden", props.class)}
        />
      </div>
    </div>
  );
}
