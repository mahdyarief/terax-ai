import type { Attachment, WorkspaceEnv } from "@/core/commands";
import { checkReadable } from "@/core/pathReadPolicy";
import { Button } from "@/ui/button";
import { Icon } from "@/ui/Icon";
import {
  Add01Icon,
  ArrowUp01Icon,
} from "@hugeicons/core-free-icons";
import { type JSX, Portal } from "@solidjs/web";
import {
  createEffect,
  createSignal,
  createUniqueId,
  For,
  Loading,
  lazy,
  onCleanup,
  Show,
} from "solid-js";
import { composerTrigger, createComposerPicker } from "./composerPicker";
import { Chip } from "./Chip";
import type { ProviderId } from "./config";

const VoiceInput = lazy(() => import("./VoiceInput"));

import { type ModelChoice, ModelPicker } from "./ModelPicker";

export interface Draft {
  text: string;
  paths: string[];
  attachments: Attachment[];
}

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_DATA_URL_BYTES = Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 128;
const MAX_TEXT_BYTES = 200_000;
const TEXT_EXTENSIONS =
  /(?:^Dockerfile$|\.(?:txt|md|json|ya?ml|toml|sh|zsh|bash|py|jsx?|tsx?|rs|go|java|c|cpp|h|hpp|html|css|csv|log|config|conf|ini|dockerfile)$)/i;
const ACCEPTED_FILES =
  "image/png,image/jpeg,image/gif,image/webp,image/bmp,image/avif,text/*,.txt,.md,.json,.yaml,.yml,.toml,.sh,.zsh,.bash,.py,.js,.jsx,.ts,.tsx,.rs,.go,.java,.c,.cpp,.h,.hpp,.html,.css,.csv,.log,.config,.conf,.ini,.dockerfile";
const IMAGE_MIME = /^image\/(?:png|jpeg|gif|webp|bmp|avif)$/i;

export function ChatComposer(props: {
  sessionId: string | null;
  draft: Draft;
  workspaceRoot?: string | null;
  workspace?: WorkspaceEnv | null;
  busy: boolean;
  cancelPending: boolean;
  enabled: boolean;
  modelId: string;
  models: ModelChoice[];
  favoriteModelIds: readonly string[];
  recentModelIds: readonly string[];
  controlsHost?: HTMLElement;
  providerAvailable?: (provider: ProviderId) => boolean;
  planMode: boolean;
  pendingEdits: number;
  onDraft: (draft: Draft) => void;
  onModel: (modelId: string) => void;
  onFavoriteModel: (modelId: string) => void;
  onPlanMode: (enabled: boolean) => void;
  onReview: () => void;
  onSettings: () => void;
  onSubmit: () => void;
  onCancel: () => void;
  onError: (error: unknown) => void;
}) {
  const id = createUniqueId();
  const listId = `${id}-suggestions`;
  let fileInput!: HTMLInputElement;
  let textarea!: HTMLTextAreaElement;
  const picker = createComposerPicker(
    () => props.workspaceRoot,
    () => props.workspace,
  );
  let dismissed: ReturnType<typeof composerTrigger>;
  const updatePicker = () => {
    const trigger =
      textarea.selectionStart === textarea.selectionEnd
        ? composerTrigger(textarea.value, textarea.selectionStart)
        : undefined;
    if (
      trigger &&
      dismissed &&
      trigger.kind === dismissed.kind &&
      trigger.start === dismissed.start &&
      trigger.end === dismissed.end &&
      trigger.query === dismissed.query
    )
      return;
    dismissed = undefined;
    picker.setTrigger(trigger);
  };
  function replaceTrigger(token: string, path?: string) {
    const match = picker.trigger();
    if (!match) return;
    const draft = props.draft;
    const after = draft.text.slice(match.end);
    const replacement = token && !/^\s/.test(after) ? `${token} ` : token;
    props.onDraft({
      ...draft,
      text: draft.text.slice(0, match.start) + replacement + after,
      paths:
        path && !draft.paths.includes(path)
          ? [...draft.paths, path]
          : draft.paths,
    });
    picker.setTrigger(undefined);
    const caret = match.start + replacement.length;
    requestAnimationFrame(() => {
      if (!disposed) {
        textarea.focus();
        textarea.setSelectionRange(caret, caret);
      }
    });
  }
  function pick(index: number) {
    const item = picker.choices()[index];
    if (item) replaceTrigger(item.path ? "" : item.token, item.path);
  }
  const [attachmentBusy, setAttachmentBusy] = createSignal(false);
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });
  if (!globalThis.CSS?.supports?.("field-sizing", "content")) {
    createEffect(
      () => props.draft.text,
      () => {
        textarea.style.height = "auto";
        textarea.style.height = `${Math.min(textarea.scrollHeight, 160)}px`;
      },
    );
  }
  createEffect(
    () => props.busy,
    (busy, previous) => {
      if (!busy && previous && props.sessionId) textarea.focus();
    },
  );
  const submit = (event: Event) => {
    event.preventDefault();
    if (!canSubmit()) return;
    picker.setTrigger(undefined);
    textarea.focus();
    const plan = /^[#/]plan(?:\s+(off|exit))?$/i.exec(props.draft.text.trim());
    if (plan) {
      props.onPlanMode(plan[1] ? false : !props.planMode);
      props.onDraft({ ...props.draft, text: "" });
      return;
    }
    props.onSubmit();
  };
  const canSubmit = () =>
    props.enabled &&
    !props.busy &&
    !attachmentBusy() &&
    Boolean(
      props.draft.text.trim() ||
        props.draft.paths.length ||
        props.draft.attachments.length,
    );
  const collectFiles = async (files: FileList | File[]) => {
    if (attachmentBusy()) return;
    const existing = props.draft.attachments.reduce(
      (total, item) =>
        total + (item.kind === "image" ? item.url.length : item.text.length),
      0,
    );
    const selected = Array.from(files);
    const projected = selected.reduce(
      (total, file) =>
        total +
        (IMAGE_MIME.test(file.type)
          ? Math.ceil((file.size * 4) / 3) + 128
          : file.size),
      existing,
    );
    if (projected > MAX_DATA_URL_BYTES) {
      props.onError(new Error("Attachments exceed the size limit."));
      return;
    }
    setAttachmentBusy(true);
    try {
      const results = await Promise.allSettled(selected.map(readAttachment));
      if (disposed) return;
      const accepted = results.flatMap((result) =>
        result.status === "fulfilled" ? [result.value] : [],
      );
      const failure = results.find((result) => result.status === "rejected");
      if (failure) props.onError(failure.reason);
      if (accepted.length)
        props.onDraft({
          ...props.draft,
          attachments: [...props.draft.attachments, ...accepted],
        });
    } finally {
      if (!disposed) setAttachmentBusy(false);
    }
  };
  const paste: JSX.EventHandler<HTMLTextAreaElement, ClipboardEvent> = (
    event,
  ) => {
    const images = Array.from(event.clipboardData?.files ?? []).filter((file) =>
      IMAGE_MIME.test(file.type),
    );
    if (!images.length || props.busy || attachmentBusy()) return;
    event.preventDefault();
    void collectFiles(images);
  };
  return (
    <form
      id={id}
      onSubmit={submit}
      class="relative m-3 space-y-1.5 rounded-2xl border border-koma-border bg-koma-panel p-2.5 focus-within:border-koma-accent/60"
    >
      <Show when={props.planMode || props.pendingEdits}>
        <div class="flex items-center gap-1.5 px-1 text-[11px] text-koma-dim">
          <Show when={props.planMode}>
            <span class="rounded bg-koma-accent/15 px-1 font-medium text-koma-accent">
              Plan mode
            </span>
          </Show>
          <Show when={props.pendingEdits}>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={props.onReview}
            >
              Review {props.pendingEdits}{" "}
              {props.pendingEdits === 1 ? "change" : "changes"}
            </Button>
          </Show>
        </div>
      </Show>
      <Show when={props.draft.paths.length || props.draft.attachments.length}>
        <div class="flex flex-wrap gap-1 px-1">
          <For each={props.draft.paths}>
            {(path) => (
              <Chip
                children={path}
                onRemove={() =>
                  props.onDraft({
                    ...props.draft,
                    paths: props.draft.paths.filter((value) => value !== path),
                  })
                }
              />
            )}
          </For>
          <For each={props.draft.attachments}>
            {(item) => (
              <Chip
                children={
                  item.kind === "selection"
                    ? `${item.source} selection`
                    : item.name
                }
                onRemove={() =>
                  props.onDraft({
                    ...props.draft,
                    attachments: props.draft.attachments.filter(
                      (value) => value !== item,
                    ),
                  })
                }
              />
            )}
          </For>
        </div>
      </Show>
      <Show when={picker.trigger()}>
        <div
          id={listId}
          role="listbox"
          aria-label="Prompt suggestions"
          class="absolute bottom-full left-0 z-20 mb-1 max-h-60 min-w-56 overflow-auto rounded-md border border-koma-border bg-koma-panel p-1 shadow-sm"
        >
          <Show
            when={picker.choices().length}
            fallback={
              <p class="px-2 py-1 text-xs text-koma-dim" role="status">
                {picker.trigger()?.kind === "@"
                  ? picker.searching()
                    ? "Searching files…"
                    : "No files found."
                  : "No matching commands or snippets."}
              </p>
            }
          >
            <For each={picker.choices()}>
              {(item, i) => (
                <button
                  type="button"
                  id={`${listId}-${i()}`}
                  tabindex="-1"
                  role="option"
                  aria-selected={i() === picker.index() ? "true" : "false"}
                  class={`block w-full truncate rounded-md px-2 py-1 text-left text-xs ${i() === picker.index() ? "bg-koma-hover text-koma-fg" : "opacity-75"}`}
                  onPointerDown={(e) => e.preventDefault()}
                  onPointerMove={() => picker.setIndex(i())}
                  onClick={() => pick(i())}
                >
                  {item.path ? item.label : `${item.token} · ${item.label}`}
                </button>
              )}
            </For>
          </Show>
        </div>
      </Show>
      <textarea
        ref={textarea}
        aria-controls={picker.trigger() ? listId : undefined}
        aria-activedescendant={
          picker.trigger() && picker.choices()[picker.index()]
            ? `${listId}-${picker.index()}`
            : undefined
        }
        onClick={updatePicker}
        onSelect={updatePicker}
        onKeyUp={(event) => {
          if (
            !event.isComposing &&
            [
              "ArrowLeft",
              "ArrowRight",
              "ArrowUp",
              "ArrowDown",
              "Home",
              "End",
              "PageUp",
              "PageDown",
            ].includes(event.key)
          )
            updatePicker();
        }}
        onBlur={() => picker.setTrigger(undefined)}
        aria-label="Message"
        placeholder="Ask Terax anything   -   # for snippets and commands, @ for files"
        rows={1}
        value={props.draft.text}
        onInput={(event) => {
          props.onDraft({ ...props.draft, text: event.currentTarget.value });
          dismissed = undefined;
          updatePicker();
        }}
        onPaste={paste}
        onKeyDown={(event) => {
          if (event.isComposing) return;
          const count = picker.choices().length;
          const match = picker.trigger();
          if (match) {
            if (
              count &&
              (event.key === "ArrowDown" || event.key === "ArrowUp")
            ) {
              event.preventDefault();
              picker.setIndex(
                (i) =>
                  (i + (event.key === "ArrowDown" ? 1 : count - 1)) % count,
              );
              return;
            }
            if (event.key === "Escape") {
              event.preventDefault();
              dismissed = match;
              if (match.kind === "@") replaceTrigger("");
              else picker.setTrigger(undefined);
              return;
            }
            if (
              count &&
              (event.key === "Tab" ||
                (event.key === "Enter" && !event.shiftKey))
            ) {
              event.preventDefault();
              if (picker.canAccept()) pick(picker.index());
              return;
            }
          }
          if (event.key === "Enter" && !event.shiftKey) {
            submit(event);
          }
        }}
        class="field-sizing-content max-h-40 min-h-5 w-full resize-none bg-transparent px-1 text-[13px] leading-relaxed text-koma-fg outline-none placeholder:text-koma-dim/70"
      />
      <Show when={props.controlsHost} fallback={<Controls />}>
        {(host) => (
          <Portal mount={host()}>
            <Controls />
          </Portal>
        )}
      </Show>
    </form>
  );

  function Controls() {
    return (
      <div class="flex items-center gap-1">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          title="Attach files"
          aria-label="Attach files"
          disabled={props.busy || attachmentBusy()}
          onClick={() => fileInput.click()}
        >
          <Icon icon={Add01Icon} size={13} strokeWidth={1.75} />
        </Button>
        <input
          type="file"
          accept={ACCEPTED_FILES}
          multiple
          ref={fileInput}
          class="hidden"
          onChange={(event) => {
            if (event.currentTarget.files?.length)
              void collectFiles(event.currentTarget.files);
            event.currentTarget.value = "";
          }}
        />
        <label class="flex items-center gap-1 rounded-md px-1 text-[10.5px] text-koma-dim">
          <input
            type="checkbox"
            checked={props.planMode}
            disabled={props.busy}
            onChange={(event) => props.onPlanMode(event.currentTarget.checked)}
          />
          Plan
        </label>
        <ModelPicker
          models={props.models}
          selected={props.modelId}
          favorites={props.favoriteModelIds}
          recent={props.recentModelIds}
          onSelect={props.onModel}
          onFavorite={props.onFavoriteModel}
          onSettings={props.onSettings}
          providerAvailable={props.providerAvailable}
        />
        <Loading>
          <VoiceInput
            sessionId={props.sessionId}
            enabled={props.enabled && !props.busy}
            onResult={(text) => {
              const draft = props.draft;
              const separator =
                draft.text && !/\s$/.test(draft.text) ? " " : "";
              props.onDraft({ ...draft, text: draft.text + separator + text });
            }}
            onError={(error) => props.onError(error)}
          />
        </Loading>
        <Show
          when={props.busy}
          fallback={
            <Button
              type="submit"
              form={id}
              size="icon-xs"
              class="bg-koma-accent text-koma-bg hover:bg-koma-accent/90"
              aria-label="Send"
              title="Send"
              disabled={!canSubmit()}
            >
              <Icon icon={ArrowUp01Icon} size={14} strokeWidth={2} />
            </Button>
          }
        >
          <Button
            type="button"
            size="icon-xs"
            aria-label="Stop"
            title="Stop"
            disabled={props.cancelPending}
            onClick={props.onCancel}
          >
            <span
              aria-hidden="true"
              class="size-2.5 rounded-[2px] bg-current"
            />
          </Button>
        </Show>
      </div>
    );
  }
}


async function readAttachment(file: File): Promise<Attachment> {
  const allowed = checkReadable(file.webkitRelativePath || file.name);
  if (!allowed.ok) throw new Error(allowed.reason);
  if (!IMAGE_MIME.test(file.type)) {
    if (
      (!file.type.startsWith("text/") && !TEXT_EXTENSIONS.test(file.name)) ||
      file.size > MAX_TEXT_BYTES
    )
      throw new Error(
        `Cannot attach ${file.name}. Choose an image or a text file up to 200 KB.`,
      );
    const text = await file.text();
    if (text.includes("\0"))
      throw new Error(`Cannot attach binary file ${file.name}.`);
    return {
      kind: "text",
      name: file.name,
      mediaType: file.type || "text/plain",
      text,
    };
  }
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  return { kind: "image", name: file.name, mediaType: file.type, url };
}
