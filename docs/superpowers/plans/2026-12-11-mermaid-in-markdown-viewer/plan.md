# Markdown preview: Mermaid opens large and copies as PNG/SVG; tables copy and download as CSV, Markdown or PNG

**Status (2026-12-11):** planned, not started.

## What the user asked

- In a rendered `.md`, a ```` ```mermaid ```` diagram should be viewable
  larger (zoom in and out), and copyable as PNG or SVG. (Part A)
- A table in a rendered `.md` should download as CSV, as Markdown, and as a
  PNG image of the table. (Part B, below Part A's checks)

## What exists

- `src/modules/markdown/MermaidBlock.tsx`: renders a fence inline, fitted to
  the column (`[&_svg]:max-w-full`). No zoom, no copy. Used by
  `MarkdownPreviewPane.tsx:231`.
- `src/modules/markdown/MermaidPreview.tsx`: the `.mmd`/`.mermaid` file
  viewer, with zoom and pan through `useZoomPan` (`src/lib/useZoomPan.ts`,
  pure math in `src/lib/zoomPan.ts`, tested) and `ZoomControls`
  (`src/components/ZoomControls.tsx`): Ctrl+scroll, pinch, buttons, Fit,
  double-click. Added in `7a27cc1c feat(preview): zoom and pan images, SVG
  and Mermaid diagrams`.
- Clipboard: `src/lib/clipboard.ts` `writeClipboardText` (Tauri plugin on
  the desktop, copy command then Clipboard API in a browser). No image copy
  anywhere yet. The capability `src-tauri/capabilities/clipboard.json`
  allows only `read-text` and `write-text`.

## Decisions (best practice: inline stays a document, the viewer is a viewer)

Zooming inside the document column fights the page's own scroll and pinch,
so the diagram stays fitted inline, and gets a small toolbar that opens a
full viewer. This is what GitHub, Notion and Obsidian do.

1. **Inline toolbar** on each rendered diagram, top right, visible on hover
   and on focus, never by hover alone (see Part B Decision 4):
   *Expand*, *Copy PNG*, *Copy SVG*. Icon buttons with `aria-label` and
   `title`; keyboard reachable. Clicking the diagram itself also expands.
2. **Viewer**: a dialog over the app (`src/components/ui/dialog.tsx`, the
   house dialog; do not add another) that shows the same
   SVG with the existing `useZoomPan` + `ZoomControls`, the same Copy PNG /
   Copy SVG buttons, and Close (Esc, the button, a click on the backdrop).
   Opens fitted; Ctrl+scroll, pinch, +/−, Fit, double-click as in
   `MermaidPreview`.
   - Reuse, do not copy: move the zoomable diagram body out of
     `MermaidPreview.tsx` into one component (for example
     `MermaidCanvas`: viewport + content + `ZoomControls`, taking an SVG
     string) and use it in both `MermaidPreview` and the viewer.
3. **Copy SVG**: the rendered SVG markup, as `text/plain` through
   `writeClipboardText` (pastes into Figma, Inkscape, draw.io, an editor),
   and additionally as `image/svg+xml` through `navigator.clipboard.write`
   where `ClipboardItem` supports that type. A copied SVG is
   self-contained: keep mermaid's inline `<style>`, add `xmlns` if missing.
4. **Copy PNG**: rasterize the SVG to a canvas at **2× its natural size**
   (sharp on HiDPI and in documents), with an opaque background in the
   current theme's background colour, then put `image/png` on the clipboard.
   - Tainted canvas: mermaid's default labels are HTML in `<foreignObject>`,
     and drawing such an SVG into a canvas makes WebKit refuse `toBlob`
     (`SecurityError`). For the PNG, render the diagram a second time with
     `htmlLabels: false` (and `flowchart.htmlLabels: false`), same theme and
     `securityLevel: "strict"`, and rasterize that. Do not change how the
     on-screen diagram renders.
   - Clipboard target: in the desktop app, try
     `navigator.clipboard.write([new ClipboardItem({"image/png": blob})])`
     first; the Tauri origin is a secure context. If WebKitGTK refuses it,
     fall back to the clipboard plugin's `writeImage`. That fallback needs
     the capability `clipboard-manager:allow-write-image` and probably
     tauri's `image-png` feature: **stop and ask the user before adding
     either** (a feature flag counts as a dependency change here).
   - In a browser on `/app`: only `navigator.clipboard.write`. Never route
     the image through the relay: the plugin would put it on the *server's*
     clipboard, not the phone's. Over plain HTTP the Clipboard API is
     missing; then offer **Download PNG** instead (an `<a download>` of the
     blob) and say why in the toast.
5. **Feedback**: a toast on success ("Copied as PNG") and on failure with the
   reason. Copy buttons are disabled while a copy runs.
6. **Size limits**: refuse to rasterize when width × height × 4 (at 2×)
   exceeds 64 MiB, and say so ("diagram too large for PNG, copy SVG
   instead"). WebKit fails silently on huge canvases.

Out of scope: editing diagrams, export to file from the `.mmd` viewer beyond
the same buttons, PDF.

## Tasks

1. Extract `MermaidCanvas` from `MermaidPreview.tsx`; `MermaidPreview`
   uses it; no visible change (its existing tests, if any, still pass).
2. Pure helpers in `src/modules/markdown/lib/mermaidExport.ts`, with tests:
   - `standaloneSvg(svg: string): string` (adds `xmlns`, keeps `<style>`,
     strips nothing else);
   - `pngSize(natural, scale = 2, limit)`: returns `{width, height}` or a
     "too large" result.
   Rasterizing (`Image` + canvas) and the clipboard calls stay in a thin
   module beside it; test them only through what jsdom allows.
3. `MermaidBlock`: toolbar (task 1 of Decisions), opens the viewer.
4. The viewer dialog, with `MermaidCanvas` and the copy buttons.
5. Copy PNG / Copy SVG / Download PNG with the fallbacks above.
6. Also put the two copy buttons in `MermaidPreview` (the `.mmd` viewer),
   next to `ZoomControls`: same code, no new behaviour.
7. `CHANGELOG.md` entry under the unreleased section, in the file's style.

## Checks

- `pnpm exec vitest run src/modules/markdown src/lib`
- `npx tsc --noEmit`; `pnpm lint` (no new errors; format only own lines)
- `pnpm build`
- Manual, on the user's side (the agent cannot drive the installed app):
  a `.md` with a flowchart, a sequence diagram and a large class diagram;
  Expand, zoom, Fit, Esc; Copy PNG then paste into an image app and into a
  chat; Copy SVG then paste into a text editor and into Inkscape or Figma;
  the same in `/app` on the phone (PNG copy over HTTPS, Download over HTTP);
  light and dark theme.

## Part B. Tables: copy, and download as CSV, Markdown or PNG

### What exists

- The preview renders with Streamdown 2.6 (`MarkdownPreviewPane.tsx:729`,
  `components = { a, code }`, no `controls` prop). Streamdown's default
  table controls include Copy (Markdown, CSV, TSV) and "Download table as
  CSV / Markdown", and it exports the helpers
  `extractTableDataFromElement`, `tableDataToCSV`, `tableDataToTSV`,
  `tableDataToMarkdown` (`node_modules/streamdown/dist/index.d.ts:328-337`).
- Its download is a blob `<a download>`. The app has no download handler
  (no `on_download` in `src-tauri/src`) and no save dialog plugin, so in the
  desktop webview that download most likely does nothing. **Check this
  first** (dev app or headless check of `/app`), and write down what
  Streamdown's table toolbar shows today and whether each item works.
- Writing a file from the frontend: `fs_write_file` (`src-tauri/src/modules/
  fs/file.rs:306`) takes text only; no command writes bytes.
  `revealItemInDir` (plugin-opener) is already used
  (`src/modules/explorer/lib/contextActions.ts`).

### Decisions

1. **One table toolbar of our own**, replacing Streamdown's for tables
   (`controls={{ table: false }}` on `<Streamdown>`, and a `table`
   component that wraps Streamdown's table markup with the toolbar; keep the
   table's look, scroll wrapper and any fullscreen Streamdown offered today,
   so nothing the user has now is lost):
   - **Copy ▾**: Markdown, CSV, TSV, PNG.
   - **Download ▾**: CSV, Markdown, PNG.
   Data comes from Streamdown's own helpers on the rendered `<table>`
   element (`extractTableDataFromElement`); do not parse the Markdown again.
   CSV uses `,` and quotes per RFC 4180 (Streamdown's `tableDataToCSV`),
   UTF-8 with a BOM so Excel opens accents correctly.
2. **Table PNG** is drawn by us onto a canvas from `TableData`, not by
   rasterizing the DOM (no `foreignObject`, so no tainted canvas, and no new
   library):
   - header row bold on the muted background, 1 px borders, cell padding
     like the preview, theme colours read from the CSS variables at the time
     of the copy, the app's UI font, 2× scale;
   - column widths from `measureText`, capped (for example 480 CSS px) with
     the text wrapped inside the cap; column alignment from the `<th>`'s
     `align`/`text-align` when present;
   - inline formatting (bold, code, links) becomes plain text: say so in the
     menu item's `title`;
   - same 64 MiB canvas limit as Part A, with the same message.
   Pure layout (`layoutTable(data, measure, options) -> cells and size`) in
   `src/modules/markdown/lib/tableImage.ts`, tested with a fake `measure`;
   drawing stays a thin function beside it.
3. **Where a download goes**:
   - **Browser (`/app`)**: a blob `<a download="<doc>-table-<n>.<ext>">`.
     That is the phone's own download, which is right.
   - **Desktop, default (no new dependency)**: save beside the document as
     `<doc name>-table-<n>.<ext>` (`<n>` = the table's position in the
     document, 1-based), never overwriting: add ` (2)`, ` (3)`… if the name
     exists. Toast "Saved <name>" with an action that reveals it
     (`revealItemInDir`). Text formats go through `fs_write_file` (confined
     like any editor save). PNG needs bytes: add **one** narrow command,
     `fs_save_export(path, bytes)`, in `src-tauri/src/modules/fs/`, that only
     creates a new file (refuses an existing one), applies the same
     workspace confinement `fs_write_file` uses, and caps the size (for
     example 64 MiB). Classify it in `web_remote/app/policy.rs` as
     `Native`: a browser downloads with its own `<a download>` and never
     needs it (that is a new command, not a loosened rule).
   - A Save dialog was offered and **not chosen** by the user (2026-12-11):
     it needs `tauri-plugin-dialog`, a new dependency. Do not add it.
4. Toolbar placement and visibility: same as Part A (top right of the
   table, small icon buttons, reachable by keyboard). Learning "Hover styles
   must not depend on the device reporting that it can hover" (2026-11-18):
   a control is never reachable by hover alone, `src/app/hover-only-
   controls.test.ts` enforces it. So the toolbar is always visible at reduced
   opacity and full on hover/focus, or always visible; not
   `@media (hover: none)`, which this repo's Windows touchscreen reports even
   with a mouse. **This also replaces Part A Decision 1's
   `@media (hover: none)` rule.**

### Tasks

B1. Check and write down Streamdown's current table toolbar and which of its
    actions work in the desktop app and in `/app`.
B2. `tableImage.ts` layout + tests; drawing function.
B3. `fs_save_export` command + Rust tests (creates a new file; refuses an
    existing one; refuses a path outside the workspace; refuses over the
    cap) + `generate_handler!` + policy class `Native` (the policy test that
    every command is classified must pass).
B4. The `table` component with the toolbar; `controls={{ table: false }}`.
B5. Copy (Markdown/CSV/TSV via `writeClipboardText`, PNG via Part A's PNG
    clipboard path) and Download (browser blob; desktop save-beside).
B6. `CHANGELOG.md` line.

### Checks (in addition to Part A's)

- `cargo test -j 2 --locked -p terax --lib -- fs:: web_remote::app::policy`
- `cargo clippy -j 2 --locked -p terax --lib --tests -- -D warnings`
- Manual for the user: a table with accents, commas, quotes and a pipe in a
  cell; Download CSV opens in a spreadsheet with the right columns and
  accents; Download Markdown round-trips (paste it back into a `.md`, it
  renders the same); Download PNG and Copy PNG look like the table in both
  themes; on the phone each download lands in the phone's downloads.

## Watch out

- Learning "Markdown preview: plugins need a remount…" (2026-11-18): the
  preview remounts on plugin changes; keep the viewer's open state outside
  anything that remounts, or a re-render closes it.
- Mermaid renders need unique ids (`MermaidBlock` uses `useId`); the second
  render for PNG needs its own id and the same cleanup on failure.
- `src/styles/compositingBudget.test.ts` forbids backdrop blurs on overlays; use an
  opaque or semi-opaque backdrop.
