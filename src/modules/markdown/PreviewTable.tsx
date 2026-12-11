import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { writeClipboardText } from "@/lib/clipboard";
import { isRemoteRuntime } from "@/lib/remoteRuntime";
import { cn } from "@/lib/utils";
import { currentWorkspaceEnv } from "@/modules/workspace/env";
import { isTauri, invoke } from "@tauri-apps/api/core";
import { ArrowDown01Icon, Copy01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  type ComponentProps,
  forwardRef,
  useCallback,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import {
  extractTableDataFromElement,
  tableDataToCSV,
  tableDataToMarkdown,
  tableDataToTSV,
} from "streamdown";
import { downloadBlob, downloadText, writePngClipboard } from "./lib/pngClipboard";
import {
  EXPORT_EXTENSIONS,
  exportFileName,
  splitDir,
  type ExportKind,
} from "./lib/tableExport";
import type { CellAlign, TableImageData } from "./lib/tableImage";
import { drawTableToPngBlob } from "./lib/tableImageDraw";

type TableProps = ComponentProps<"table"> & { node?: unknown };

const alignOf = (cell: Element): CellAlign => {
  const attr = (cell.getAttribute("align") ?? "").toLowerCase();
  const style = (cell.getAttribute("style") ?? "").toLowerCase();
  if (
    attr === "center" ||
    style.includes("text-align:center") ||
    style.includes("text-align: center")
  )
    return "center";
  if (
    attr === "right" ||
    style.includes("text-align:right") ||
    style.includes("text-align: right")
  )
    return "right";
  return "left";
};

/** Streamdown's plain table data, plus header alignment for the PNG. */
function imageData(table: HTMLTableElement): TableImageData {
  const data = extractTableDataFromElement(table);
  const aligns = Array.from(table.querySelectorAll("thead th")).map(alignOf);
  return { headers: data.headers, rows: data.rows, aligns };
}

async function pathExistsOnDisk(path: string): Promise<boolean> {
  try {
    await invoke("fs_stat", { path, workspace: currentWorkspaceEnv() });
    return true;
  } catch {
    return false;
  }
}

/**
 * Our table wrapper (Streamdown's own table controls are off): the same
 * boxed, scrolling table Streamdown draws, with our Copy / Download menus.
 * The document path comes from the pane, so a desktop download can save
 * beside the document. The toolbar is always visible, dimmed until hover
 * or focus — never reachable by hover alone.
 */
export function makePreviewTable(docPath: string) {
  return forwardRef<HTMLTableElement, TableProps>(
    function PreviewTable({ children, node: _node, ...props }, ref) {
      const wrapRef = useRef<HTMLDivElement>(null);
      const tableRef = useRef<HTMLTableElement | null>(null);
      const [busy, setBusy] = useState(false);
      const busyRef = useRef(false);

      const setTableRef = useCallback(
        (el: HTMLTableElement | null) => {
          tableRef.current = el;
          if (typeof ref === "function") ref(el);
          else if (ref)
            (ref as { current: HTMLTableElement | null }).current = el;
        },
        [ref],
      );

      const tableEl = useCallback((): HTMLTableElement | null => {
        return (
          tableRef.current ??
          wrapRef.current?.querySelector<HTMLTableElement>("table") ??
          null
        );
      }, []);

      /** 1-based position among the rendered tables of this document. */
      const liveIndex = useCallback((): number => {
        const el = tableEl();
        if (!el) return 1;
        const all = Array.from(
          el.ownerDocument.querySelectorAll<HTMLTableElement>(
            '[data-streamdown="table"]',
          ),
        );
        const at = all.indexOf(el);
        return at >= 0 ? at + 1 : 1;
      }, [tableEl]);

      const dataOf = useCallback((): TableImageData => {
        const el = tableEl();
        if (!el) throw new Error("Table not found");
        return imageData(el);
      }, [tableEl]);

      const textOf = useCallback(
        (kind: "csv" | "tsv" | "md"): string => {
          const current = dataOf();
          if (kind === "csv") return tableDataToCSV(current);
          if (kind === "tsv") return tableDataToTSV(current);
          return tableDataToMarkdown(current);
        },
        [dataOf],
      );

      const run = useCallback(async (task: () => Promise<void>) => {
        if (busyRef.current) return;
        busyRef.current = true;
        setBusy(true);
        try {
          await task();
        } catch (error) {
          toast.error("Table export failed", {
            description:
              error instanceof Error ? error.message : String(error),
          });
        } finally {
          busyRef.current = false;
          setBusy(false);
        }
      }, []);

      const copyText = useCallback(
        (kind: "csv" | "tsv" | "md") => {
          void run(async () => {
            await writeClipboardText(textOf(kind));
            toast.success(
              kind === "csv"
                ? "Copied as CSV"
                : kind === "tsv"
                  ? "Copied as TSV"
                  : "Copied as Markdown",
            );
          });
        },
        [run, textOf],
      );

      const copyPng = useCallback(() => {
        void run(async () => {
          const blob = await drawTableToPngBlob(dataOf());
          try {
            await writePngClipboard(blob);
            toast.success("Copied as PNG");
          } catch (error) {
            downloadBlob(blob, exportFileName(docPath, liveIndex(), "png"));
            toast(
              "Copied as PNG is not available here — downloaded instead",
              {
                description:
                  error instanceof Error ? error.message : String(error),
              },
            );
          }
        });
      }, [dataOf, docPath, liveIndex, run]);

      const download = useCallback(
        (kind: ExportKind) => {
          void run(async () => {
            const index = liveIndex();
            const filename = exportFileName(docPath, index, kind);
            if (!isTauri() || isRemoteRuntime()) {
              if (kind === "png") {
                downloadBlob(
                  await drawTableToPngBlob(dataOf()),
                  filename,
                );
              } else if (kind === "csv") {
                downloadText(
                  `\uFEFF${textOf("csv")}`,
                  filename,
                  "text/csv;charset=utf-8",
                );
              } else {
                downloadText(
                  textOf("md"),
                  filename,
                  "text/markdown;charset=utf-8",
                );
              }
              toast.success(`Downloaded ${filename}`);
              return;
            }
            // Desktop: save beside the document, never overwriting.
            const { dir } = splitDir(docPath);
            const ext = EXPORT_EXTENSIONS[kind];
            const stem = filename.slice(0, -(ext.length + 1));
            let candidate = filename;
            for (
              let suffix = 2;
              await pathExistsOnDisk(dir + candidate);
              suffix += 1
            ) {
              candidate = `${stem} (${suffix}).${ext}`;
              if (suffix > 10000)
                throw new Error("Could not find a free file name");
            }
            const target = dir + candidate;
            if (kind === "png") {
              const blob = await drawTableToPngBlob(dataOf());
              const bytes = Array.from(
                new Uint8Array(await blob.arrayBuffer()),
              );
              await invoke<string>("fs_save_export", {
                root: dir,
                path: target,
                data: bytes,
                workspace: currentWorkspaceEnv(),
              });
            } else {
              const body =
                kind === "csv" ? `\uFEFF${textOf("csv")}` : textOf("md");
              await invoke("fs_write_file", {
                path: target,
                content: body,
                workspace: currentWorkspaceEnv(),
                source: "markdown-export",
              });
            }
            toast.success(`Saved ${candidate}`, {
              action: {
                label: "Reveal",
                onClick: () => {
                  void revealItemInDir(target).catch(() => {});
                },
              },
            });
          });
        },
        [dataOf, docPath, liveIndex, run, textOf],
      );

      const menuButton =
        "flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-muted-foreground opacity-70 transition-opacity hover:text-foreground hover:opacity-100 focus-visible:opacity-100 disabled:opacity-40 group-hover:opacity-100 group-focus-within:opacity-100";

      return (
        <div
          ref={wrapRef}
          className="group relative my-4 flex flex-col gap-2 rounded-lg border border-border bg-sidebar p-2"
          data-streamdown="table-wrapper"
        >
          <div className="flex items-center justify-end gap-1">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  disabled={busy}
                  title="Copy table"
                  aria-label="Copy table"
                  className={menuButton}
                >
                  <HugeiconsIcon icon={Copy01Icon} size={12} />
                  Copy
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => copyText("md")}>
                  Markdown
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => copyText("csv")}>
                  CSV
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => copyText("tsv")}>
                  TSV
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={copyPng}
                  title="Drawn as plain text: bold, code and links lose their formatting"
                >
                  PNG
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  disabled={busy}
                  title="Download table"
                  aria-label="Download table"
                  className={cn(menuButton)}
                >
                  <HugeiconsIcon icon={ArrowDown01Icon} size={12} />
                  Download
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => download("csv")}>
                  CSV
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => download("md")}>
                  Markdown
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => download("png")}
                  title="Drawn as plain text: bold, code and links lose their formatting"
                >
                  PNG
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <div className="max-h-[300px] overflow-auto rounded-md border border-border bg-background">
            <table
              {...props}
              ref={setTableRef}
              data-streamdown="table"
              className="w-full border-collapse"
            >
              {children}
            </table>
          </div>
        </div>
      );
    },
  );
}
