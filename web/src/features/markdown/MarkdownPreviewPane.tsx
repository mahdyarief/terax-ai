import "./markdownPreview.css";
import { createAssetGrant } from "@/core/assetGrant";
import type { WorkspaceEnv } from "@/core/commands";
import { previewBoundary } from "@/features/markdown/lib/assetPath";
import { splitFrontmatter } from "@/features/markdown/lib/frontmatter";
import { findMarkdownFragment } from "@/features/markdown/lib/headingAnchors";
import { stampHeadingIds } from "@/features/markdown/lib/stampHeadingIds";
import type { MarkdownViewMode as MarkdownView } from "@/ui/MarkdownViewToggle";
import { createEffect, createMemo, createSignal, Show } from "solid-js";
import { MarkdownFindBar } from "./MarkdownFindBar";
import { parseMarkdown, parseMarkdownForPreview } from "./markdownContent";
import {
  createMarkdownDocument,
  type MarkdownStatus,
} from "./markdownDocument";
import { OnThisPage } from "./OnThisPage";
import { renderMarkdown } from "./renderMarkdown";
import { parseHeadings, type TocHeading } from "./useMarkdownHeadings";

export type MarkdownPreviewProps = {
  path: string;
  workspace?: WorkspaceEnv | null;
  workspaceRoot?: string | null;
  visible: boolean;
  onSetView: (mode: MarkdownView) => void;
  onOpenFile?: (path: string, pin?: boolean, fragment?: string) => void;
  scrollToFragment?: string | null;
  onFragmentConsumed?: () => void;
  onRunCommand?: (command: string) => boolean;
  /** Live buffer override (split/rendered from the editor). When set, the
   * disk document is bypassed so dirty edits render immediately. */
  source?: string | null;
};

function documentMessage(status: MarkdownStatus) {
  switch (status.kind) {
    case "loading":
      return "Loading…";
    case "error":
      return `Failed to read file: ${status.message}`;
    case "binary":
      return "Binary file — cannot render as markdown.";
    case "toolarge":
      return `File is ${status.size} bytes; limit ${status.limit}.`;
    case "ready":
      return null;
  }
}

export function MarkdownPreviewPane(props: MarkdownPreviewProps) {
  const workspace = () => props.workspace ?? null;
  const status = createMarkdownDocument(
    () => props.path,
    () => props.visible,
    workspace,
  );
  const [outlineHidden, setOutlineHidden] = createSignal(
    (() => {
      try {
        return localStorage.getItem("terax-outline-hidden") === "1";
      } catch {
        return false;
      }
    })(),
  );

  const [finding, setFinding] = createSignal(false);
  const [revision, setRevision] = createSignal(0);
  const hideOutline = () => {
    setOutlineHidden(true);
    try {
      localStorage.setItem("terax-outline-hidden", "1");
    } catch {
      /* ignore */
    }
  };
  const showOutline = () => {
    setOutlineHidden(false);
    try {
      localStorage.removeItem("terax-outline-hidden");
    } catch {
      /* ignore */
    }
  };

  const content = createMemo(() => {
    // Live buffer wins: rendered/split preview the current editor text even
    // when it is dirty and has not been saved to disk yet.
    if (props.source !== undefined && props.source !== null)
      return props.source;
    const current = status();
    return current.kind === "ready" ? current.content : null;
  });
  const headings = createMemo<TocHeading[]>(() => {
    const text = content();
    if (text === null) return [];
    return parseHeadings(splitFrontmatter(text).body);
  });
  const frontmatter = createMemo(() => {
    const text = content();
    return text === null ? null : splitFrontmatter(text).frontmatter;
  });
  const tree = createMemo(() => {
    const text = content();
    if (text === null) return null;
    const body = splitFrontmatter(text).body;
    try {
      return parseMarkdownForPreview(body);
    } catch {
      return parseMarkdown(body);
    }
  });
  const boundary = createMemo(() =>
    previewBoundary(props.path, props.workspaceRoot ?? null),
  );
  const grant = createAssetGrant(
    () => (content() === null ? null : boundary()),
    workspace,
  );
  let scroll!: HTMLDivElement;
  let body!: HTMLDivElement;
  let scrollTop = 0;
  let localImages: ReturnType<typeof renderMarkdown>["localImages"] = [];
  const [activeHeadingId, setActiveHeadingId] = createSignal<
    string | undefined
  >();
  const [outlineWidth, setOutlineWidth] = createSignal<number>(
    (() => {
      try {
        return Math.max(
          160,
          Number(localStorage.getItem("terax-outline-width") || 208),
        );
      } catch {
        return 208;
      }
    })(),
  );

  const renderInput = createMemo(() => ({
    tree: tree(),
    path: props.path,
    boundary: boundary(),
  }));

  createEffect(
    () => props.path,
    () => {
      scrollTop = 0;
      scroll.scrollTop = 0;
    },
  );

  createEffect(renderInput, (input) => {
    if (!input.tree) {
      body.replaceChildren();
      localImages = [];
      return;
    }

    const controller = new AbortController();
    const rendered = renderMarkdown(input.tree, {
      path: input.path,
      boundary: input.boundary,
      openFile: (...args) => props.onOpenFile?.(...args),
      runCommand: (command) => props.onRunCommand?.(command) ?? false,
      signal: controller.signal,
    });
    body.replaceChildren(rendered.fragment);
    localImages = rendered.localImages;
    stampHeadingIds(body, headings());
    setRevision((n) => n + 1);
    if (scroll.scrollTop !== scrollTop) scroll.scrollTop = scrollTop;
    return () => controller.abort();
  });

  createEffect(
    () => ({ input: renderInput(), url: grant.urlFor(boundary()) }),
    ({ url }) => {
      for (const { image, path } of localImages) {
        const src = url ? grant.urlFor(path) : null;
        if (src && image.getAttribute("src") !== src) image.src = src;
        if (!src && image.hasAttribute("src")) image.removeAttribute("src");
      }
    },
  );

  createEffect(
    () => ({
      visible: props.visible,
      fragment: props.scrollToFragment,
      input: renderInput(),
    }),
    ({ visible, fragment, input }) => {
      if (!visible || !fragment || !input.tree) return;
      stampHeadingIds(body, headings());
      findMarkdownFragment(body, fragment)?.scrollIntoView({ block: "start" });
      props.onFragmentConsumed?.();
    },
  );

  createEffect(
    () => props.visible,
    (visible) => {
      if (visible) return;
      for (const menu of body.querySelectorAll<HTMLButtonElement>(
        'button[aria-expanded="true"]',
      )) {
        menu.click();
      }
      body.querySelector<HTMLDialogElement>("dialog[open]")?.close();
    },
  );

  const showOutlinePanel = () => !outlineHidden() && headings().length > 0;
  const showOutlineToggle = () => outlineHidden() && headings().length > 0;

  return (
    <div
      class={[
        "relative flex h-full w-full overflow-hidden bg-background",
        !props.visible && "pointer-events-none",
      ]}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
          e.preventDefault();
          setFinding(true);
        }
      }}
      tabindex={-1}
    >
      <Show when={finding()}>
        <MarkdownFindBar
          root={() => body}
          revision={revision()}
          onClose={() => setFinding(false)}
        />
      </Show>
      <Show when={showOutlinePanel()}>
        <aside
          role="navigation"
          aria-label="Document outline"
          class="order-2 relative shrink-0 overflow-hidden border-s border-border bg-popover/30 px-2.5 py-3 pt-11"
          style={{ width: `${outlineWidth()}px` }}
        >
          <div
            class="absolute inset-y-0 left-0 w-1 cursor-col-resize"
            onMouseDown={(e) => {
              e.preventDefault();
              const startX = e.clientX;
              const startW = outlineWidth();
              const onMove = (ev: MouseEvent) => {
                const next = Math.max(
                  160,
                  Math.min(480, startW + (startX - ev.clientX)),
                );
                setOutlineWidth(next);
                try {
                  localStorage.setItem("terax-outline-width", String(next));
                } catch {}
              };
              const onUp = () => {
                window.removeEventListener("mousemove", onMove);
                window.removeEventListener("mouseup", onUp);
              };
              window.addEventListener("mousemove", onMove);
              window.addEventListener("mouseup", onUp);
            }}
          />
          <OnThisPage
            headings={headings()}
            activeHeadingId={activeHeadingId()}
            onNavigate={(h) => {
              const el = body.querySelector<HTMLElement>(
                `[data-heading-id="${CSS.escape(h.id)}"]`,
              );
              if (el) {
                el.scrollIntoView({ block: "start" });
                setActiveHeadingId(h.id);
              }
            }}
            onHide={hideOutline}
          />
        </aside>
      </Show>
      <div
        ref={scroll}
        onScroll={() => {
          scrollTop = scroll.scrollTop;
          const nodes = body.querySelectorAll<HTMLElement>("[data-heading-id]");
          const edge = scroll.getBoundingClientRect().top + 80;
          let current = nodes[0]?.dataset.headingId;
          for (const node of nodes) {
            if (node.getBoundingClientRect().top <= edge)
              current = node.dataset.headingId;
            else break;
          }
          setActiveHeadingId(current);
        }}
        class={[
          "order-1 min-w-0 flex-1 overflow-auto px-8 py-6 [scroll-padding-top:3rem]",
          !showOutlinePanel() ? "pt-11" : "",
        ]
          .filter(Boolean)
          .join(" ")}
      >
        <Show when={showOutlineToggle() || props.onSetView}>
          <div class="sticky top-0 z-10 float-end -me-4 -mt-2 flex items-center gap-1">
            <Show when={showOutlineToggle()}>
              <button
                type="button"
                onClick={showOutline}
                class="rounded border border-border bg-popover/90 px-1.5 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
                title="Show outline"
              >
                Outline
              </button>
            </Show>
            <Show when={props.onSetView}>
              <button
                type="button"
                onClick={() => props.onSetView("split")}
                class="rounded border border-border bg-popover/90 px-1.5 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
                title="Edit with the preview alongside"
              >
                Split
              </button>
              <button
                type="button"
                onClick={() => props.onSetView("raw")}
                class="rounded border border-border bg-popover/90 px-1.5 py-0.5 text-[11px] text-muted-foreground hover:text-foreground"
                title="Switch to raw markdown"
              >
                Raw
              </button>
            </Show>
          </div>
        </Show>
        <Show when={documentMessage(status())}>
          {(message) => (
            <p
              class={[
                "text-[12px]",
                status().kind === "error"
                  ? "text-destructive"
                  : "text-muted-foreground",
              ]}
            >
              {message()}
            </p>
          )}
        </Show>
        <Show when={grant.error()}>
          {(error) => (
            <div class="mb-3 text-xs text-muted-foreground">
              <p role="alert">Local images unavailable: {error()}</p>
              <button type="button" class="underline" onClick={grant.retry}>
                Retry images
              </button>
            </div>
          )}
        </Show>
        <Show when={frontmatter()?.fields}>
          {(fields) => (
            <dl class="mb-4 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[12px]">
              {fields().map(([key, value]) => (
                <>
                  <dt class="font-medium text-muted-foreground">{key}</dt>
                  <dd class="truncate">{value}</dd>
                </>
              ))}
            </dl>
          )}
        </Show>
        <div
          ref={body}
          class="select-text space-y-4 whitespace-normal [&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
        />
      </div>
    </div>
  );
}
