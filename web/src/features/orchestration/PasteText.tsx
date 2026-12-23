import { isRemoteWorkspace } from "@/core/remoteWorkspace";
import { writeClipboardText } from "@/core/textClipboard";
import { Button } from "@/ui/button";
import { CopyButton } from "@/ui/copy-button";
import type { JSX } from "@solidjs/web";
import { createSignal, Show } from "solid-js";

/** How this device pastes into a Terax terminal. */
function pasteKeys(): string {
  if (
    typeof matchMedia === "function" &&
    matchMedia("(pointer: coarse)").matches
  )
    return "paste it and press Enter";
  // The person's own computer: on /app the host may run another system.
  const agent = navigator.userAgent ?? "";
  if (/Mac|iPhone|iPad/.test(agent)) return "press Cmd+V and Enter";
  // The desktop's terminal on Linux hands plain Ctrl+V to its program.
  return isRemoteWorkspace() || agent.includes("Windows")
    ? "press Ctrl+V and Enter"
    : "press Ctrl+Shift+V and Enter";
}

export function pasteHint(tab?: string, what = "task"): string {
  return `Copy the ${what}, then ${pasteKeys()} in ${tab ? `"${tab}"` : "its tab"}.`;
}

/** A text that the person pastes. Terax itself never types it anywhere. */
export function PasteText(props: {
  text: string;
  tabId?: number;
  /** Shows the tab and puts the keyboard in its terminal. */
  focus: (tabId: number) => void;
  /** Terax types the text now, so there is nothing to do. */
  typing?: boolean;
  children?: JSX.Element;
}) {
  let shown: HTMLPreElement | undefined;
  const [failed, setFailed] = createSignal(false);
  const copyAndOpen = (tabId: number) =>
    // Called inside the click: browsers refuse a later copy.
    void writeClipboardText(props.text).then(
      () => {
        setFailed(false);
        props.focus(tabId);
      },
      () => {
        setFailed(true);
        if (shown) getSelection()?.selectAllChildren(shown);
      },
    );
  return (
    <>
      <pre
        ref={(el) => {
          shown = el;
        }}
        class="max-h-40 w-full select-text overflow-auto whitespace-pre-wrap break-all"
      >
        {props.text}
      </pre>
      <Show when={!props.typing}>
        <Show when={failed()}>
          <p role="alert" class="break-words text-destructive">
            Couldn't copy. Copy the selected text yourself, then open the tab.
          </p>
        </Show>
        <div class="flex flex-wrap gap-2">
          <Show
            when={props.tabId !== undefined}
            fallback={<CopyButton text={props.text} />}
          >
            <Button size="sm" onClick={() => copyAndOpen(props.tabId!)}>
              Copy & open tab
            </Button>
            <Show when={failed()}>
              <Button
                size="sm"
                variant="outline"
                onClick={() => props.focus(props.tabId!)}
              >
                Open tab
              </Button>
            </Show>
          </Show>
          {props.children}
        </div>
      </Show>
    </>
  );
}
