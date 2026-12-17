import { Icon } from "@/ui/Icon";
import { Cancel01Icon } from "@hugeicons/core-free-icons";
import { cn } from "@/core/utils";
import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";

type IconData = readonly (readonly [string, Readonly<Record<string, number | string>>])[];

export type ChipTone =
  | "neutral"
  | "blue"
  | "violet"
  | "emerald"
  | "sky"
  | "amber"
  | "primary";

const BOX = "border-border/40 bg-foreground/[0.03] text-foreground/75";

const TONES: Record<ChipTone, string> = {
  neutral: BOX,
  blue: BOX,
  violet: BOX,
  emerald: BOX,
  sky: BOX,
  amber: BOX,
  primary: BOX,
};

export function Chip(props: {
  tone?: ChipTone;
  icon?: IconData;
  iconNode?: JSX.Element;
  label?: string;
  title?: string;
  onRemove?: () => void;
  removeLabel?: string;
  children?: JSX.Element;
  class?: string;
}) {
  const tone = () => props.tone ?? "neutral";
  return (
    <div
      title={props.title}
      class={cn(
        "group inline-flex h-[22px] items-center gap-1.5 rounded-md border text-[11px] leading-none",
        props.children ? "px-2" : "px-1.5",
        "animate-in fade-in-0 zoom-in-95 duration-150",
        !props.onRemove && "pointer-events-none select-none",
        TONES[tone()],
        props.class,
      )}
    >
      {props.iconNode ??
        (props.icon && (
          <Icon icon={props.icon} size={11} strokeWidth={1.75} class="shrink-0" />
        ))}
      <Show when={props.label}>
        {(label) => <span class="opacity-55">{label()}</span>}
      </Show>
      <Show when={props.children != null}>
        <span class="max-w-[12rem] truncate font-medium">{props.children}</span>
      </Show>
      <Show when={props.onRemove}>
        <button
          type="button"
          onClick={() => props.onRemove?.()}
          aria-label={props.removeLabel ?? "Remove"}
          class="relative -mr-0.5 ml-0.5 grid size-3.5 shrink-0 place-items-center rounded-sm opacity-0 transition-opacity hover:!opacity-100 focus-visible:opacity-100 group-hover:opacity-60 before:absolute before:-inset-1 before:content-['']"
        >
          <Icon icon={Cancel01Icon} size={10} strokeWidth={2} />
        </button>
      </Show>
    </div>
  );
}

// Back-compat: Solid's old ChatComposer used `label` as the whole value.
// When no children are supplied, render `label` as the value text.
export function LegacyChip(props: Parameters<typeof Chip>[0]) {
  // If label provided but no children, move label into children slot.
  if (props.label && props.children == null) {
    return (
      <Chip
        {...props}
        label={undefined}
        children={props.label}
      />
    );
  }
  return <Chip {...props} />;
}
