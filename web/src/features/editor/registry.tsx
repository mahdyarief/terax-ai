import type { SpaceMeta_Serialize } from "@/core/commands";
import type { PaneContentRegistry } from "@/features/panes";
import { lazy, Loading } from "solid-js";

const FilePane = lazy(() => import("./FilePane"), { export: "FilePane" });

export function editorRegistry(options: {
  spaceFor(tabId: number): SpaceMeta_Serialize | undefined;
  close(tabId: number): void;
  open(path: string, line?: number, column?: number): Promise<void>;
}): PaneContentRegistry {
  return {
    editor: (props) => (
      <Loading>
        <FilePane
          {...props}
          spaceId={options.spaceFor(props.tab.id)?.id}
          workspace={options.spaceFor(props.tab.id)?.env}
          workspaceRoot={options.spaceFor(props.tab.id)?.root}
          onClose={() => options.close(props.tab.id)}
          onOpenFile={options.open}
        />
      </Loading>
    ),
  };
}
