import { Icon } from "@/ui/Icon";
import { CodeIcon, HashtagIcon, TerminalIcon } from "@hugeicons/core-free-icons";
import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";
import { Chip } from "./Chip";

type IconData = readonly (readonly [string, Readonly<Record<string, number | string>>])[];

export type FileAttachment = {
  id: string;
  name: string;
  kind: "image" | "text" | "selection";
  mediaType: string;
  url?: string;
  text?: string;
  source?: "terminal" | "editor";
};

export type Snippet = {
  id: string;
  handle: string;
  name: string;
  description?: string;
};

export type CommandChip = { name: string; label: string; icon: IconData };

export function ChipsRow(props: {
  files: readonly FileAttachment[];
  onRemoveFile: (id: string) => void;
  snippets: readonly Snippet[];
  onRemoveSnippet: (id: string) => void;
  commands: readonly CommandChip[];
  onRemoveCommand: (name: string) => void;
  leading?: JSX.Element;
}) {
  const hasAttachments =
    props.files.length > 0 ||
    props.snippets.length > 0 ||
    props.commands.length > 0;
  if (!props.leading && !hasAttachments) return null;
  return (
    <div class="flex flex-wrap items-center gap-1.5">
      {props.leading}
      <For each={[...props.commands]}>
        {(cmd) => (
          <Chip
            icon={HashtagIcon}
            title={cmd.label}
            onRemove={() => props.onRemoveCommand(cmd.name)}
            removeLabel="Remove command"
          >
            #{cmd.name}
          </Chip>
        )}
      </For>
      <For each={[...props.snippets]}>
        {(s) => (
          <Chip
            tone="primary"
            icon={HashtagIcon}
            title={s.description || s.name}
            onRemove={() => props.onRemoveSnippet(s.id)}
            removeLabel="Remove snippet"
          >
            {s.handle}
          </Chip>
        )}
      </For>
      <For each={[...props.files]}>
        {(f) => (
          <Chip
            iconNode={fileIcon(f)}
            onRemove={() => props.onRemoveFile(f.id)}
          >
            {f.name}
            <Show when={f.kind === "selection" && f.text}>
              <span class="ml-1 opacity-60">
                · {selLineCount(f.text ?? "")}L
              </span>
            </Show>
          </Chip>
        )}
      </For>
    </div>
  );
}

function fileIcon(f: FileAttachment): JSX.Element {
  if (f.kind === "image" && f.url) {
    return (
      <img
        src={f.url}
        alt=""
        class="size-4 shrink-0 rounded object-cover"
      />
    );
  }
  if (f.kind === "selection") {
    return (
      <Icon
        icon={f.source === "editor" ? CodeIcon : TerminalIcon}
        size={11}
        strokeWidth={1.75}
        class="shrink-0 opacity-80"
      />
    );
  }
  return (
    <span class="shrink-0 font-mono text-[10px] opacity-70">
      {extOf(f.name)}
    </span>
  );
}

function selLineCount(text: string): number {
  if (!text) return 0;
  const trimmed = text.replace(/\n+$/, "");
  if (!trimmed) return 0;
  return trimmed.split("\n").length;
}

function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i === -1 ? "FILE" : name.slice(i + 1).toUpperCase();
}
