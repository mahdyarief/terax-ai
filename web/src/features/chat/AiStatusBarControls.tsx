import { Icon } from "@/ui/Icon";
import { Button } from "@/ui/button";
import { ModelPicker, type ModelChoice } from "./ModelPicker";
import {
  Add01Icon,
  ArrowUp01Icon,
  Message01Icon,
  Mic01Icon,
  StopCircleIcon,
} from "@hugeicons/core-free-icons";
import { cn } from "@/core/utils";
import { Show } from "solid-js";

export function AiOpenButton(props: { onOpen: () => void; compact?: boolean }) {
  return (
    <button
      type="button"
      onClick={props.onOpen}
      class="flex h-6 items-center gap-1.5 rounded-md border border-border/60 bg-card px-2 text-xs text-muted-foreground transition-colors hover:border-border hover:bg-accent hover:text-foreground animate-in slide-in-from-top-2 duration-200 ease-out"
      title="Open AI agent"
      aria-label={props.compact ? "Open AI agent" : undefined}
    >
      {props.compact ? (
        <Icon icon={ArrowUp01Icon} size={13} strokeWidth={1.8} />
      ) : (
        <span>Open AI agent</span>
      )}
    </button>
  );
}

export function AiStatusBarControls(props: {
  models?: ModelChoice[];
  selectedModelId?: string;
  onModel?: (id: string) => void;
  onFavorite?: (id: string) => void;
  favoriteModelIds?: readonly string[];
  recentModelIds?: readonly string[];
  onSettings?: () => void;
  providerAvailable?: (provider: string) => boolean;
  isBusy?: boolean;
  canSend?: boolean;
  onAttach?: (files: FileList | null) => void;
  onSubmit?: () => void;
  onStop?: () => void;
  onClosePanel?: () => void;
  onToggleMini?: () => void;
  miniOpen?: boolean;
  toggleHint?: string;
  miniHint?: string;
  voiceSupported?: boolean;
  voiceHasKey?: boolean;
  voiceRecording?: boolean;
  voiceTranscribing?: boolean;
  onVoiceStart?: () => void;
  onVoiceStop?: () => void;
}) {
  let fileInput!: HTMLInputElement;
  return (
    <div class="flex items-center gap-0.5">
      <input
        ref={fileInput}
        type="file"
        multiple
        class="hidden"
        onChange={(e) => {
          props.onAttach?.(e.currentTarget.files);
          e.currentTarget.value = "";
        }}
      />
      <button
        type="button"
        title="Attach file or image"
        onClick={() => fileInput.click()}
        disabled={props.isBusy}
        class="size-6 rounded-md text-muted-foreground hover:text-foreground"
      >
        <Icon icon={Add01Icon} size={12} strokeWidth={2} />
      </button>
      <Show when={props.voiceSupported}>
        <button
          type="button"
          title={
            !props.voiceHasKey
              ? "Voice needs a key"
              : props.voiceRecording
                ? "Stop & transcribe"
                : props.voiceTranscribing
                  ? "Transcribing…"
                  : "Voice input"
          }
          onClick={() =>
            props.voiceRecording ? props.onVoiceStop?.() : props.onVoiceStart?.()
          }
          disabled={props.isBusy || props.voiceTranscribing || !props.voiceHasKey}
          class={cn(
            "size-6 rounded-md text-muted-foreground hover:text-foreground",
            props.voiceRecording && "bg-destructive/10 text-destructive",
          )}
        >
          <Show
            when={props.voiceRecording}
            fallback={
              props.voiceTranscribing ? (
                <span class="size-3" />
              ) : (
                <Icon icon={Mic01Icon} size={12} strokeWidth={1.75} />
              )
            }
          >
            <span class="size-2 terax-blink rounded-full bg-destructive" />
          </Show>
        </button>
      </Show>
      <Show when={props.models && props.onModel}>
        {(_state) => (
          <ModelPicker
            models={props.models as ModelChoice[]}
            selected={props.selectedModelId ?? ""}
            favorites={props.favoriteModelIds ?? []}
            recent={props.recentModelIds ?? []}
            onSelect={(id) => props.onModel?.(id)}
            onFavorite={(id) => props.onFavorite?.(id)}
            onSettings={() => props.onSettings?.()}
            providerAvailable={props.providerAvailable}
          />
        )}
      </Show>
      <span class="mx-1 h-8 w-px bg-border" aria-hidden="true" />
      <Button
        onClick={() => props.onClosePanel?.()}
        title="Close AI panel"
        size="xs"
        variant="ghost"
        aria-label="Close AI panel"
        class="text-[11px] text-foreground/85 px-1"
      >
        {props.toggleHint ?? ""}
      </Button>
      <button
        type="button"
        title={`${props.miniOpen ? "Close" : "Open"} AI chat window`}
        onClick={() => props.onToggleMini?.()}
        class="size-6 rounded-md text-muted-foreground hover:text-foreground"
      >
        <Icon icon={Message01Icon} size={12} strokeWidth={1.75} />
      </button>
      <Show
        when={props.isBusy}
        fallback={
          <Button
            type="button"
            size="icon"
            onClick={() => props.onSubmit?.()}
            disabled={!props.canSend}
            class="h-5.5 w-7.5 ml-1"
            aria-label="Send"
            title="Send (Enter)"
          >
            <Icon icon={ArrowUp01Icon} size={12} strokeWidth={1.75} />
          </Button>
        }
      >
        <Button
          type="button"
          size="icon"
          variant="ghost"
          onClick={() => props.onStop?.()}
          class="size-6"
          aria-label="Stop"
          title="Stop"
        >
          <Icon icon={StopCircleIcon} size={12} strokeWidth={1.75} />
        </Button>
      </Show>
    </div>
  );
}
