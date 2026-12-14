import type { VisibleBlocks } from "@/features/terminal/block/lib/blockTypes";
import type { GhosttyBlocks } from "@/features/terminal/ghostty/GhosttyBlocks";
import type { AdaptedGhosttyTerminalModel } from "@/features/terminal/ghostty/AdaptedGhosttyTerminalModel";
import { createEffect, createSignal, For, onCleanup } from "solid-js";

const EMPTY: VisibleBlocks = { blocks: [], sticky: null, generation: 0 };

/**
 * Block chrome over a block-mode tab. Ported from React RemoteBlockOverlay.
 * The PTY output carries OSC 133 marks, so GhosttyBlocks finds the blocks.
 */
export function RemoteBlockOverlay(props: {
  controller: GhosttyBlocks;
  model: AdaptedGhosttyTerminalModel;
  cellHeight: number;
}) {
  const [visible, setVisible] = createSignal<VisibleBlocks>(EMPTY);
  createEffect(() => props.controller, () => {
    const update = () => setVisible(props.controller.visibleBlocks(props.cellHeight));
    update();
    const unsub = props.model.subscribeDamage(update);
    onCleanup(unsub);
  });
  return (
    <div class="pointer-events-none absolute inset-0 overflow-hidden">
      <For each={visible().blocks}>
        {(block) => (
          <div
            class="absolute inset-x-0 border-l-2 border-primary/40"
            style={{
              top: `${Math.max(0, block.headerTop)}px`,
              height: `${Math.max(0, block.bottom - block.headerTop)}px`,
            }}
          >
            <div class="flex items-baseline gap-2 px-2 text-xs text-muted-foreground">
              <span class="truncate font-mono text-foreground/80">
                {block.command || "shell"}
              </span>
              {block.running ? (
                <span class="text-xs">running…</span>
              ) : (
                <span class={block.ok ? "text-emerald-500" : "text-destructive"}>
                  {block.exitCode === null ? "" : `exit ${block.exitCode}`}
                </span>
              )}
            </div>
          </div>
        )}
      </For>
    </div>
  );
}
