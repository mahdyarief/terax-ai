import { createSignal, For, Show } from "solid-js";

export type TransferState = {
  id: string;
  label: string;
  kind: "upload" | "download";
  status: "active" | "done" | "error";
  message?: string;
};

/**
 * Small transfer toasts. Session-scoped: state lives only in this signal.
 */
export function TransferToasts(props: {
  items: () => TransferState[];
  onCancel?: (id: string) => void;
}) {
  const [dismissed, setDismissed] = createSignal<Set<string>>(new Set());
  return (
    <div
      aria-live="polite"
      class="pointer-events-none fixed bottom-4 right-4 z-50 flex w-64 flex-col gap-2"
    >
      <For each={props.items().filter((i) => !dismissed().has(i.id))}>
        {(item) => (
          <div class="pointer-events-auto rounded-md border border-border bg-card px-3 py-2 text-xs shadow-md">
            <div class="flex items-center justify-between gap-2">
              <span class="truncate font-medium">{item.label}</span>
              <div class="flex shrink-0 items-center gap-1">
                <Show when={item.status === "active" && props.onCancel}>
                  <button
                    type="button"
                    aria-label={`Cancel ${item.label}`}
                    onClick={() => props.onCancel?.(item.id)}
                    class="text-muted-foreground hover:text-foreground"
                  >
                    Cancel
                  </button>
                </Show>
                <button
                  type="button"
                  aria-label={`Dismiss ${item.label}`}
                  onClick={() =>
                    setDismissed((prev) => new Set(prev).add(item.id))
                  }
                  class="text-muted-foreground hover:text-foreground"
                >
                  ×
                </button>
              </div>
            </div>
            <p class="mt-0.5 text-muted-foreground">
              {item.status === "active"
                ? item.kind === "upload"
                  ? "Uploading…"
                  : "Downloading…"
                : item.status === "error"
                  ? (item.message ?? "Failed")
                  : "Done"}
            </p>
          </div>
        )}
      </For>
      <Show when={false}>
        <span />
      </Show>
    </div>
  );
}

export type { TransferState as TransferToastState };
