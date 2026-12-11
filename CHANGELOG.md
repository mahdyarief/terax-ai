# Changelog — Terax dy

This is the changelog of the **dy** build of Terax, a fork of
[crynta/terax-ai](https://github.com/crynta/terax-ai). It lists what the dy
build adds on top of upstream Terax 0.9.0. Versions carry a `-dy` suffix.

Installers are on the
[Releases page](https://github.com/mahdyarief/terax-ai/releases). They are not
code-signed; see the release notes for how to open them.

## Unreleased

### Markdown preview: diagrams and tables

- A ```` ```mermaid ```` diagram in a rendered document opens large with
  zoom and pan (and from the `.mmd` preview too): Expand in its toolbar,
  or click the diagram, then Ctrl+scroll, pinch, the − / % / + / Fit
  buttons, a double-click, Esc or Close. Copy PNG (2×, theme background)
  and Copy SVG put the diagram on the clipboard in both the inline
  toolbar, the large view, and the `.mmd` viewer; the large view also
  downloads a PNG. On a phone over plain HTTP, where copying an image is
  not available, the PNG downloads instead and the toast says why.
- A table in a rendered document gets Copy (Markdown, CSV, TSV, PNG) and
  Download (CSV, Markdown, PNG). CSV carries a UTF-8 BOM so spreadsheets
  open accented text; the PNG is drawn as plain text (bold, code and
  links lose their formatting) in the current theme. On the desktop a
  download saves beside the document as `<doc>-table-<n>.<ext>` (never
  overwriting: ` (2)`, ` (3)`…) with a Reveal action on the toast; in
  `/app` it is the browser's own download. Streamdown's old table toolbar
  (Copy Markdown/CSV/TSV, Download CSV/Markdown as a blob link, and a
  fullscreen view) is replaced by this one; its blob download did
  nothing in the desktop webview, which has no download handler, and its
  copy needed the Clipboard API the desktop copy path does not use.

### Agents resume after a restart

- A pane remembers the agent conversation it was running: the session id a
  hook reports is kept on the pane in `terax-spaces.json` (an optional leaf
  field; an older file loads unchanged) and removed when the session ends.
- After a restart, a pane whose shell is gone starts a fresh shell in its
  saved folder and resumes that conversation once the shell draws its first
  prompt (`claude --resume <id>`, `codex resume <id>`, `gemini --resume`, `pi
  --session`, `opencode --session`, `grok --resume`). The stored id is cleared
  as the line is typed, so it is never replayed.
- Settings → General → Terminal → **Resume agents after a restart**
  (`terminalResumeAgents`, on by default) turns it off.
- New page: [docs/restart.md](docs/restart.md), what survives a restart.
- The dy release workflow now fails when the tag disagrees with the version in
  `package.json`, the Tauri config, either `Cargo.toml` or the wix version
  (`scripts/check-release-version.mjs`).

### Background terminals (off by default)

- Settings → General → Terminal → **Background terminals**
  (`terminalHost`) moves this machine's shells into a small background host, so
  they keep running when Terax restarts or updates. Off, terminals run inside
  the app exactly as before.
- A hosted shell is attached from its replay log at start, so a saved pane
  comes back with the output it already had; quitting detaches instead of
  ending it, and the quit prompt can stop the host's shells instead
  ("Stop background terminals too").
- The host is part of Terax: no separate install, enable or update step. It
  runs from a copy in Terax's data dir, starts detached, is checked by
  capability (`host.v1`), and exits by itself when nothing needs it.
- If the host cannot be copied, started or reached, Terax says so once and
  keeps opening terminals inside the app. Settings shows the host's state, its
  version, a "Stop all" action, and any shell no tab names.

## 0.9.9-dy — 2026-12-04

### Terminals outlive every window and page

- A terminal lives as long as its shell. Desktop windows, the browser `/app`
  and `/monitor` only show a space and type into it; closing a window,
  reloading or closing a page, or a phone losing its connection never ends a
  shell. A closed page's spaces are shown in the main window again after a
  60 s grace.
- Moving a space to another window or device changes which one shows it; the
  shell stays where it is and the new view replays its recent output. The
  old handoff (lease transfer, rescue, parking, rollback) is gone, and with it
  the moves that could fail half way.
- One writer for `terax-spaces.json`: tab changes from any window or page are
  applied by the Terax process and written at once, so windows no longer
  overwrite each other's layout and a window that dies mid-edit loses nothing.
- `/monitor` lists every space from that store, including spaces no window
  shows, and its open, close and type actions run in the process.

### Web remote

- Each `/app` and `/monitor` page sends its requests over one WebSocket, so a
  phone with several tabs open no longer waits on the browser's connection
  limit.
- `--public-host` serves Terax behind a Cloudflare Tunnel.
- `/monitor` shows a jump-to-bottom button when a zoomed terminal is scrolled
  away from its newest lines.
- A Live Server page opened from `/app` loads through the host's `/proxy/`,
  instead of a blocked frame pointing at the browser's own localhost.
- HTTPS through `tailscale serve` is on by default with the Tailscale bind,
  for `--remote-serve` too (`--no-https` turns it off). Without it Terax
  serves plain HTTP and logs why.
- Terminals in a browser on `/app` draw with WebGL unless Settings asks for
  WebGPU: over HTTPS a phone's WebGPU drew terminal text invisible.
- `/monitor`'s typing keys are one row that swipes sideways, like `/app`'s
  key bar on a phone.
- A page notices a dead connection within about 25 s (a phone that changed
  networks or slept) and opens a new one, instead of holding keystrokes until
  the browser gives up.
- `/monitor` no longer resizes a terminal on its own, typing or not, so
  opening it on a phone does not shrink the terminal in `/app` or on the
  desktop: it shrinks text no smaller than about 11 px and scrolls sideways,
  following the cursor, pinch zooms, and remembers the zoom. The Fit button
  (remembered per browser, off by default) fits the terminal to this screen
  instead. One shell has one size, so with Fit on the view in use wins: the
  monitor when it is shown or touched, a desktop pane when it takes the
  focus, which puts its own size back.
- `/monitor`'s terminal scrolls through its history with a swipe or the mouse
  wheel, after a zoomed view has scrolled to its edge; the jump-to-bottom
  button brings it back to the newest lines.
- Typing in `/app` no longer stops after a few reloads: a page sent every
  resize in a terminal's history back to the host, doubling each boot until
  the connection refused keystrokes. Keystrokes also get their own budget.
- `/app` installs as an app, one per host ("Terax · <machine>"), from its
  HTTPS address; Settings → Remote keeps a list of other hosts to open.
- One browser can keep several `/app` tabs open, each with its own spaces: 2
  over plain HTTP, 3 over HTTPS. A reload keeps the tab's spaces, a duplicated
  tab is a new one, and a revoke closes every tab of the device. A tab past
  the limit says so instead of staying blank.
- A web upload of many small files sends them as one batch request (one PUT
  to `/api/app/upload/<id>/batch?files=…`, at most 8 MiB and 512 files), so a
  folder of hundreds of files no longer meets the 64-request transfer limit.
- Terminal output lost on a flaky connection is sent again instead of the
  terminal being rebuilt from its history (which could garble a full-screen
  app such as Claude Code). The host keeps sent output until the page
  confirms it, and the page asks for it again after a lost response.
- The agent launcher starts with 1 instance instead of 2.
- Live Server serves a folder on a predictable port: the base port from
  Settings → General → Live Server (5500 by default), or the next free one
  after it, instead of a random port.
- The file explorer's context menu has **Duplicate**: it copies a file or
  folder beside itself as `name copy.ext` (then `name copy 2.ext`), on the
  desktop and in `/app`.

### Look

- The loading screen and a connecting terminal show the Terax mark over one
  slim progress bar instead of a spinner; the words appear only when loading
  takes longer than a moment.

### Zoom in previews

- Images, SVG files and Mermaid diagram files zoom and pan: Ctrl/Cmd+scroll
  or a trackpad pinch zooms at the pointer, two fingers pinch on a touch
  screen, the − / % / + / Fit buttons step, a double-click switches between
  fit and 100%, and a mouse drag pans. SVG and diagrams stay sharp at any
  size. Works the same in the browser `/app`.

### Extract zip

- Right-click a `.zip` in the explorer and pick Extract Here: it unpacks
  into a new folder beside the archive (`site.zip` → `site`, or
  `site copy` when that exists), never replacing anything. An archive with
  one top folder unpacks as that folder. Works in local, WSL and SSH
  workspaces and in the browser `/app`. Paths that would leave the folder
  are refused, symbolic links are skipped, and unpacking stops past 16 GiB.

### Phone key row

- Ctrl, Alt and Shift on the phone key row (`/monitor` typing and `/app`)
  latch and combine on the next key: Shift then Tab, Ctrl then ←, Ctrl then
  a typed c, Shift then Enter. Keys are encoded as the desktop's would be,
  so arrows follow the program's cursor mode and Kitty-protocol programs get
  their own sequences. ^C stays one tap; the separate S-Tab key is gone.

### Monitor sidebar

- Each space in the `/monitor` sidebar carries its colour and initial, and
  its tabs a matching edge. A space with no colour gets a fixed one from the
  same palette.
- Tap a space's header to fold or unfold its tabs; folded spaces are
  remembered across reloads and still show a waiting agent.
- A monitor that may type fills the screen: a grid another view sized larger
  shrinks to stay whole instead of being cut off at the edges, and the empty
  zoom bar under it is gone.

### Fixes

- `/monitor` sends a terminal's input in order: text typed before Enter
  could arrive after it, so a prompt submitted from a phone stayed unsent.
- Typing in `/app` no longer waits for the host's GTK main thread: each
  command read the relay page's address through it, so any stall there held
  every keystroke ("Typing is not reaching the terminal"). The address is now
  read once when the relay loads.
- An `/app` tab whose session another tab took over shows only that notice,
  without a "could not process output" toast for each of its terminals.
- A terminal in a browser (`/app` and `/monitor`) no longer flashes black
  while output streams: its WebGL canvas is composited normally instead of
  being sent desynchronized to the display.
- Uploading a folder of many small files from `/app` no longer fails with
  "The host is busy (429)": the host's refusal says when its transfer budget
  has room (`Retry-After`), and the upload waits that long instead of
  spending one of its six retries.
- A PDF opens from a phone's browser: where the browser has no inline PDF
  viewer, the editor shows the file with an Open PDF action instead of the
  browser's blocked-content page.
- Copy works on a phone: the copy command runs inside the tap that asked for
  it, before the Clipboard API can spend the gesture, and a failed copy says
  so instead of doing nothing.
- A tap on a URL in a phone's terminal opens it, unless the program is reading
  the mouse; the key row gained a Copy button for the selected text.
- A replayed terminal no longer types old query answers into the shell, and
  empty spaces can be moved.
- A page that takes several spaces at once shows the right terminal under each
  space's name.
- "Focus window" on a space shows its window even when the window never
  painted itself visible or is gone (it is recreated), and a space shown on
  another device says so instead of doing nothing. A new space window that
  has not shown itself after 3 s is shown anyway.
- After a page's connection drops (a phone sleeping, a network change), its
  terminals view their running shells again by themselves; Retry opens a new
  shell only when the old one is gone, and the layout always records each
  pane's shell.
- Space windows: a window closes once its space is brought back or shown
  elsewhere (not if it comes back first), shows its space again after a
  cancelled close, takes its last tab with it when its last shell exits, and
  ends its private terminals on close; deleting a space ends its shells
  wherever it was shown; main keeps at least one space of its own.
- Terminal: autoscroll stops when the selection is pruned during a drag
  (#1538).
- A code fence without a language renders as a block in AI chat and Markdown
  previews, keeping its lines and spacing (#1473).
- `pnpm build:cli` finds the built `terax-cli` when `CARGO_TARGET_DIR` or
  `build.target-dir` moves Cargo's output (#1470).
- Source Control: `git commit` waits up to 180 s for commit hooks, and a
  timeout says the hooks did not finish and points at a possible stale
  `index.lock` (#1370).

## 0.9.8-dy — 2026-11-30

### Terax in the browser

- `terax --remote-serve` serves a headless machine to paired browsers.
  `/monitor` lists every terminal tab by workspace and can type into one;
  `/app/` is the full app, with the same tabs, spaces, editor, explorer and
  agents. HTTPS is offered through `tailscale serve`.
- Pairing uses one-time codes (several can be open at once). A browser that
  pairs gets typing, tabs and the full app at once; the desktop can narrow a
  device's access. A browser with the full app can delete another paired
  device, never itself; grants and pairing stay on the desktop.
- Every browser command goes through a deny-by-default policy, rate limits
  and an audit log, and the listener is locked down (Host and Origin checks,
  the `X-Terax-Remote` header, a strict CSP).
- The explorer downloads any file, or a folder as a zip, and takes dropped
  files and folders; downloads resume for an hour, uploads stage and then
  import atomically. Opened PDFs and images render in `/app`.
- `/proxy/<port>/` reaches a dev server on the host, WebSocket HMR included.
- Monitor and App switch both ways from the same pill, on a phone too.

### Phones

- `/app` and `/monitor` fit a phone: the sidebar is a drawer, the status bar
  compacts, nothing is cut at the edges, and safe areas are respected.
- The keyboard opens on a tap and the page shrinks above it, so the agent's
  prompt stays visible. A key row under the terminal adds Esc, Tab, a sticky
  Ctrl and the arrows.
- In a terminal a swipe scrolls, a long press selects a word, and a tap
  clicks a program that reads the mouse.
- Hover cards (the resource card, the Monitor hint) open on a tap.

### Spaces across devices

- A space belongs to one window at a time. Picking a space open on another
  device or in a focus window says where it is open and moves it here only
  on Yes; the window it leaves shows "Open here" instead of taking it back.
- Two browsers no longer fight over a space ("The move was rolled back"),
  and bringing a space back asks the window that really holds it.
- When a browser page closes, its live terminals are rescued into the host's
  main window and come back to that device when it returns. A terminal that
  is still connecting shows so, and offers Bring terminals back or Retry.
- A terminal whose output broke rebuilds itself and keeps its shell.

### Status bar and tools

- Host CPU, memory and storage (every disk, and the explorer folder's size)
  in the footer, with a resource card; on `/app` too.
- Dev servers the terminals print show in the status bar, with open and copy.
- Live Server serves a folder at `http://localhost` with live reload.
- CLI agents are managed in Settings, custom agents can be added, and agent
  commands can be set per workspace.
- The HTML preview can run a trusted folder's scripts and CDN libraries.

### Fixes

- Copy Path and Copy Relative Path copy again.
- `/app` shows a loading screen in the app's theme instead of a white page.

### From upstream pull requests

- Terminal: releasing the mouse button ends a selection and its autoscroll
  (#1523); a click that moves a few pixels no longer becomes a selection
  (#1525).
- Modal backdrops keep the window's rounded corners on Windows and Linux
  (#1496).
- Quick Open hides file results that belong to a previous search scope
  (#1430).
- Tests only: ble.sh keeps reporting the cwd after every prompt, so the fix
  already in dy stays covered (#1519).

## 0.9.7-dy — 2026-11-26

### From issues

- Terminal tabs show a program's OSC 9;4 progress (winget, PowerShell 7.5
  and others) as a thin bar along the tab: the share done, a sweeping
  segment when there is no number, red on error and amber while paused
  (#5).
- The status bar shows the repository's branch, `*` for changes and `↑`/`↓`
  for commits to push and pull. Clicking it switches to another branch or
  creates one. Settings > General turns it off (#9).
- Split panes keep the sizes they were dragged to when a space is restored,
  and a double-click on the line between them makes them even (#8).
- Shell history (Ctrl+P / Ctrl+N) is a shortcut you can move, so Go to file
  can take Ctrl+P. Settings > Shortcuts notes a key two shortcuts share, or
  a recorded Ctrl+letter that terminals then may not receive (#7).

### From pull requests

- The spaces switcher has a search box, and a preview the site refuses to
  frame has an "Open in browser" button (#4 by rayss868).

## 0.9.6-dy — 2026-11-24

### From upstream pull requests

Open pull requests from upstream Terax, taken ahead of their merge. See
[docs/contributing/upstream-prs.md](docs/contributing/upstream-prs.md) for
the full review, including those dy already covers.

- Explorer: Rename in the context menu, and F2 (#1508).
- Explorer: a file at a drive's root (`C:/`) is renamed, moved, pasted and
  watched in that root, not in the drive's current folder (#1464).
- Terminal: double-click selects a word and triple-click a line again
  (#1520); selection autoscroll stays steady while dragging (#1515); the
  WebGL view stays fitted to the grid (#1514); TUI apps no longer get bursts
  of mouse wheel reports (#1500); the prompt keeps its original presentation
  deadline (#1521).
- PowerShell terminals no longer fail to start their integration for users
  with `Set-StrictMode` in their profile (#1263).
- The tab strip scrolls by the wheel's real distance (#1466).
- Pasting: two quick pastes arrive in the order they were made, an image's
  path included (#1506); a paste waits for a copy still in progress, and
  quick copies land in order (#1484); with Claude Code or another agent
  running, Cmd+V or Ctrl+Shift+V of an image sends the empty paste the agent
  reads the image on (#1472); Ctrl released before V is reported correctly
  (#1478).
- macOS: Cmd+click opens terminal links while a program tracks the mouse,
  such as Claude Code in fullscreen (#1504).
- Middle-click closes a tab (#1265).

## 0.9.5-dy — 2026-11-24

### SSH remote workspaces

- **Connect to SSH Host...** from the command palette or the new SSH menu in
  the status bar opens a folder on a server as a space, like VS Code's
  Remote-SSH. Hosts come from `~/.ssh/config` and recent connections.
- Terax installs a small agent on the server the first time (static Linux
  builds for x86_64 and arm64 ship with the installer) and reinstalls it
  when the app's version changes.
- In a server's space, everything works on the server: the file explorer,
  the editor, file operations, find in files and the file finder, source
  control with live status, terminals, and the AI's file and shell tools,
  including background processes. Secrets on the server stay hidden from the
  AI as they do locally.
- ssh's own questions (passwords, passphrases, host keys) are asked in a
  Terax dialog.
- Connections are kept alive and reconnect on their own. A terminal that
  dropped with its server reopens in the same folder when the server is back,
  and the explorer shows the state, the reason and Connect while it is away.
- The SSH menu lists every connection with its state, Reconnect, Disconnect
  and Show log. The space switcher and the tab strip name a server's host.

### Terminal

- Paste an image: an image on the clipboard is saved as a PNG in a
  `terax-image` folder and its path is pasted (on a server it is uploaded to
  `~/.cache/terax-image`). Ctrl+V still hands the image to a running AI agent
  such as Claude Code, which attaches it itself.
- Open a tab with any installed shell: hover Terminal in the "+" menu.
  Windows finds PowerShell, Windows PowerShell, Command Prompt, Git Bash
  (also from Scoop or a custom folder), MSYS2, Cygwin and Nushell. The default
  stays the one in Settings.

### Interface

- The SSH log, connection errors, terminal errors, toasts and the askpass
  prompt can be selected and copied, with Copy buttons where they help.
- Everything in the status bar, its menus included, uses one text and icon
  size; long menus scroll with a visible scrollbar.
- The new tab menu no longer cuts its shortcuts.

### Fixes

- In a space with a folder, the file explorer follows the terminal's `cd`
  again while it stays inside that folder.

## 0.9.4-dy — 2026-11-23

### Tabs and editor

- **Split view**: a tab's context menu has "Split right". The tab shows on the
  right while the active tab stays on the left; drag the divider to resize
  (double-click resets), and "Close split view" returns to one pane.
- **Open to the Side**: a file's context menu in the explorer opens it on the
  right of a split view, so two files (say a .docx and an .xlsx) sit side by
  side.
- `.mmd` and `.mermaid` files open as rendered diagrams, with the same Raw,
  Split and Rendered views as Markdown. A broken diagram keeps the last good
  render under an error banner.
- Text files too large to open show their start and load more as you scroll.

### Workspace

- Open or change the workspace folder from the File Explorer, the space
  switcher and the command palette, with a native folder picker. New terminals
  and spaces start in the workspace folder.

### Fixes

- Word documents that contain line breaks open again.
- The space list shows its scrollbar.
- The diagram error banner no longer sits on its own layer over the preview.

### From upstream

- Markdown preview renders links and local images.
- New AI models in the model list (Gemini 3.5 Flash-Lite, Gemini 4 Hydrogen)
  and deprecated ones removed.

## 0.9.3-dy — 2026-11-18

### Markdown

- Markdown files get three views: **Rendered**, **Split** and **Raw**. The
  preview follows what you type, including changes you have not saved, and in
  Split it scrolls with the editor.
- Switching views keeps undo history, the cursor, unsaved text and your place
  in the document.
- Links work in the preview: `#heading` links jump to the heading, and relative
  links open the file in a tab.
- Mermaid diagrams and TeX math are rendered.
- YAML frontmatter is shown as a small table.
- Find in the rendered view with Ctrl/Cmd+F.
- In the editor, Ctrl+B and Ctrl+I toggle bold and italic, and pasting a URL
  over selected text makes a link.
- The outline remembers whether you hid it.

### File previews

- SVG files open as an image, with a Rendered / Source switch.
- Text in DOCX, XLSX and CSV previews can be selected and copied.
- DOCX and XLSX previews reload when the file changes on disk and keep the
  selected sheet.
- A text file too large to open (a 70 MB JSON, a long log) shows its first
  256 KB read-only instead of only "File too large", with a "Reveal in folder"
  button. Large CSV files show their first rows as a table.
- The HTML preview keeps its scroll position while you edit. Scripts in a page
  that pulls in local files stay off until you trust the folder.

### Spaces and windows

- Opening a space in its own window now carries its tabs and running terminals
  with it. Before, the tabs could come back as fresh shells or disappear.
- Opening the same space in a window a second time works.
- Tabs that cannot move (unsaved editors, private terminals) stay in the main
  window, and a message says so.
- A space window shows only its own space.

### Touch and keyboard

- Hover styles and hover-only buttons work on touchscreen laptops.
- Tabs and spaces can be dragged by touch (press and hold).
- Delete closes the focused tab.

## 0.9.2-dy — 2026-11-16

### Spaces and windows

- Tabs move between windows with their terminal still running: the shell, its
  output and its scrollback carry over instead of restarting.
- A space window can no longer open another copy of itself, and opening a
  space that already has a window focuses that window.

### Fixes

- Terminal input and resizes are accepted only from the window that currently
  shows the terminal.

## 0.9.1-dy — 2026-11-15

### Spaces and windows

- A space can be opened in its own window. All windows stay in sync: renaming,
  recoloring, reordering or deleting a space shows up everywhere.
- "Bring back to this window" returns a space to the main window, and tabs can
  be moved across windows.
- Space windows left over from a crash are reclaimed on the next start.

### Editor and previews

- HTML files have a sandboxed preview, and binary files show a summary.
- A Problems panel lists diagnostics, with counts in the status bar.
- The Markdown preview has an outline.

### Interface

- Sidebar panels and the terminal have visible scrollbars.
- A button and a shortcut jump the terminal to its newest output.
- The Files / Git / Problems rail collapses to icons when the sidebar is
  narrow.

### AI

- Gemini 3.5 Flash-Lite and Gemini 4 Hydrogen are in the model list.

### Fixes

- The command palette searches content and recent files in the current
  workspace only.
- The Markdown preview no longer misses a change made right after it opens.

## 0.9.0-dy — 2026-11-14

First dy build, based on upstream Terax 0.9.0.

- CSV, DOCX and XLSX files, and images, can be previewed.
- Ctrl+C copies when text is selected in the terminal, and still interrupts
  the running program when nothing is selected.
- The terminal resizes right away after its window moves to another monitor.
