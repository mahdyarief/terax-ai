#!/usr/bin/env node
// Measures the Agents panel controls in a real Chromium with a fine and a
// coarse pointer at 1440 and 390 px. The fixture uses the real stylesheet and
// the classes the panel components render.

import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { createServer } from "vite";

const ROOT = resolve(import.meta.dirname, "../..");
const WEB = resolve(ROOT, "web");
const ALLOWED = [
  WEB,
  ROOT,
  realpathSync(resolve(WEB, "node_modules")),
  ...(existsSync(resolve(WEB, "../node_modules"))
    ? [realpathSync(resolve(WEB, "../node_modules"))]
    : []),
];
const OUT_ARG = process.argv.find((arg) => arg.startsWith("--out="));
const OUT = OUT_ARG ? resolve(OUT_ARG.slice("--out=".length)) : null;

const BUTTON =
  "inline-flex shrink-0 items-center justify-center rounded-4xl border border-transparent bg-clip-padding h-8 gap-1 px-3 text-sm font-medium whitespace-nowrap transition-all outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 pointer-coarse:min-h-11 pointer-coarse:min-w-11";
const GHOST_BUTTON =
  "inline-flex shrink-0 items-center justify-center rounded-4xl border border-transparent bg-clip-padding h-8 gap-1 px-3 text-sm font-medium whitespace-nowrap transition-all outline-none select-none hover:bg-muted pointer-coarse:min-h-11 pointer-coarse:min-w-11";
const OUTLINE_BUTTON =
  "inline-flex shrink-0 items-center justify-center rounded-4xl border border-transparent bg-clip-padding h-8 gap-1 px-3 text-sm font-medium whitespace-nowrap transition-all outline-none select-none border-border bg-background hover:bg-muted pointer-coarse:min-h-11 pointer-coarse:min-w-11";
const ICON_BUTTON =
  "inline-flex shrink-0 items-center justify-center rounded-4xl border border-transparent bg-clip-padding size-8 gap-1 text-sm font-medium whitespace-nowrap transition-all outline-none select-none border-border bg-background hover:bg-muted";

const fixture = `<!doctype html>
<html class="dark">
<head><meta charset="utf-8"><title>Agents controls</title><style>*,*::before,*::after{transition:none!important;animation:none!important}</style></head>
<body class="bg-background text-foreground">
<div class="rounded-md" data-style-reference style="display:none"></div>
<div id="panel" class="agents-ui flex min-w-0 flex-col gap-3 text-xs" style="width:360px;max-width:100%;margin:15px;font-family:'JetBrains Mono',monospace;padding:12px;border:1px solid var(--sidebar-border);background:var(--sidebar);font-size:12px;color:var(--foreground)">
  <header class="flex min-w-0 items-center gap-2">
    <strong class="min-w-0 flex-1 truncate" title="Agents · Space 2">Agents · Space 2</strong>
    <button type="button" data-slot="button" data-variant="ghost" data-size="sm" class="${GHOST_BUTTON}">Close</button>
  </header>
  <div role="tablist" aria-label="Agents views" class="flex min-w-0 items-center gap-4 border-b border-koma-border">
    <button type="button" role="tab" class="min-h-8 border-b-2 px-0 py-1 text-xs pointer-coarse:min-h-11 pointer-coarse:min-w-11 border-koma-accent text-koma-fg">Tasks</button>
    <button type="button" role="tab" class="min-h-8 border-b-2 px-0 py-1 text-xs pointer-coarse:min-h-11 pointer-coarse:min-w-11 border-transparent text-koma-dim">Coordinator</button>
  </div>
  <section aria-label="Start a coordinator" class="flex min-w-0 flex-col gap-2">
    <div class="flex min-w-0 flex-col gap-1">
      <label class="flex min-w-0 flex-col gap-1">Worker approval
        <select aria-label="Worker approval" class="min-w-0 max-w-full border border-koma-border bg-koma-bg p-2 text-xs pointer-coarse:min-h-11">
          <option>Always allow</option>
        </select>
      </label>
      <p class="break-words text-koma-dim">Workers start without asking, at most 3 at once, at your cost.</p>
    </div>
    <div class="flex min-w-0 flex-wrap items-center gap-2">
      <select aria-label="Coordinator agent" class="min-w-0 max-w-40 border border-koma-border bg-koma-bg p-2 text-xs pointer-coarse:min-h-11">
        <option>Claude</option>
      </select>
      <button type="button" data-slot="button" data-variant="default" data-size="sm" class="${BUTTON}">Start</button>
    </div>
    <div class="flex min-w-0 flex-wrap items-center gap-2">
      <span class="min-w-0 flex-1 truncate" title="Use the current terminal instead">Use the current terminal instead</span>
      <button type="button" data-slot="button" data-variant="outline" data-size="sm" class="${OUTLINE_BUTTON}">Bind current terminal</button>
    </div>
  </section>
  <section aria-label="Coordinator" class="flex min-w-0 flex-col gap-2">
    <div class="flex min-w-0 flex-wrap items-center gap-2">
      <span class="min-w-0 flex-1 truncate" title="Roles, skills, models, shared text">Roles, skills, models, shared text</span>
      <button type="button" data-slot="button" data-variant="outline" data-size="sm" class="${OUTLINE_BUTTON}">Team settings</button>
    </div>
    <label class="flex min-w-0 flex-col gap-1">Model
      <input aria-label="Coordinator model" class="min-w-0 border border-koma-border bg-koma-bg p-2 text-xs" value="sonnet">
    </label>
    <label class="flex min-w-0 flex-col gap-1">Start text
      <textarea aria-label="Start text" class="min-h-20 min-w-0 resize-y border border-koma-border bg-koma-bg p-2 text-xs">text</textarea>
    </label>
    <details open>
      <summary class="cursor-pointer text-[11px] font-semibold text-koma-dim pointer-coarse:min-h-11">Advanced</summary>
      <div class="flex min-w-0 flex-col gap-2 pt-2">
        <div class="flex min-w-0 flex-wrap items-center gap-2">
          <span class="min-w-0 flex-1 truncate">Use the current terminal instead</span>
          <button type="button" data-slot="button" data-variant="outline" data-size="sm" class="${OUTLINE_BUTTON}">Bind current terminal</button>
        </div>
      </div>
    </details>
    <details open><summary>Additional skills</summary></details>
  </section>
  <section aria-label="Tasks" class="flex min-w-0 flex-col gap-3">
    <section aria-label="Needs you" class="flex min-w-0 flex-col gap-1">
      <article class="flex min-w-0 flex-col gap-1 border-b border-koma-border pb-2">
        <div class="flex min-w-0 items-start gap-2">
          <button type="button" class="flex min-w-0 flex-1 flex-col items-start gap-1 text-left pointer-coarse:min-h-11" aria-expanded="false">
            <strong class="w-full truncate" title="Fix CSV import">Fix CSV import</strong>
            <span class="w-full truncate text-koma-dim">worker-1 · Claude · 3 min</span>
          </button>
          <div class="flex shrink-0 flex-wrap items-center gap-1">
            <button type="button" data-slot="button" data-variant="outline" data-size="sm" class="${OUTLINE_BUTTON}">Take over</button>
            <button type="button" data-slot="button" data-variant="outline" data-size="sm" class="${OUTLINE_BUTTON}">Stop</button>
          </div>
        </div>
      </article>
      <article class="flex min-w-0 flex-col gap-1 border-b border-koma-border pb-2">
        <div class="flex min-w-0 items-start gap-2">
          <button type="button" class="flex min-w-0 flex-1 flex-col items-start gap-1 text-left pointer-coarse:min-h-11" aria-expanded="false">
            <strong class="w-full truncate" title="Add tests">Add tests</strong>
            <span class="w-full truncate text-koma-dim">worker-2 · Codex · 1 min</span>
          </button>
          <div class="flex shrink-0 flex-wrap items-center gap-1">
            <button type="button" data-slot="button" data-variant="outline" data-size="sm" class="${OUTLINE_BUTTON}">Stop</button>
          </div>
        </div>
      </article>
    </section>
  </section>
  <section aria-label="Approval" class="flex min-w-0 flex-col gap-2">
    <label class="flex min-w-0 items-start gap-2">
      <input type="checkbox" class="mt-0.5 shrink-0">
      <span class="min-w-0 break-words">Allow for this session</span>
    </label>
    <div class="flex min-w-0 flex-wrap items-center gap-2">
      <button type="button" data-slot="button" data-variant="outline" data-size="sm" class="${OUTLINE_BUTTON}">Details</button>
      <button type="button" data-slot="button" data-variant="outline" data-size="sm" class="${OUTLINE_BUTTON}">Decline</button>
      <button type="button" data-slot="button" data-variant="default" data-size="sm" class="${BUTTON}">Approve 2</button>
    </div>
  </section>
  <section aria-label="Pending stop requests" class="space-y-2">
    <div class="flex items-center justify-between gap-3 rounded border p-2">
      <span>worker-1 (claude) · stop requested</span>
      <div class="flex gap-1">
        <button type="button" data-slot="button" data-variant="default" data-size="default" class="${BUTTON}">Confirm stop</button>
        <button type="button" data-slot="button" data-variant="outline" data-size="default" class="${OUTLINE_BUTTON}">Deny</button>
      </div>
    </div>
  </section>
  <div class="flex items-center gap-2">
    <button type="button" aria-label="First icon action" data-slot="button" data-variant="outline" data-size="icon-sm" class="${ICON_BUTTON}"><svg width="16" height="16"><rect width="16" height="16"></rect></svg></button>
    <button type="button" aria-label="Second icon action" data-slot="button" data-variant="outline" data-size="icon-sm" class="${ICON_BUTTON}"><svg width="16" height="16"><circle cx="8" cy="8" r="6"></circle></svg></button>
    <button type="button" data-slot="button" data-variant="outline" data-size="sm" class="${OUTLINE_BUTTON}">Open tab</button>
  </div>
  <form class="space-y-1.5" onsubmit="event.preventDefault()">
    <label class="block text-[11px]" for="worktree-name">New worktree name · branch from current HEAD</label>
    <div class="flex gap-1">
      <input id="worktree-name" type="text" value="fix" class="min-w-0 flex-1 rounded border border-border bg-background px-1.5 py-1 text-xs">
      <button type="submit" data-slot="button" data-variant="default" data-size="xs" class="${BUTTON}">Create worktree</button>
    </div>
  </form>
  <aside aria-label="Team settings" class="flex min-w-0 flex-col gap-3">
    <div class="flex flex-wrap items-end gap-2">
      <select aria-label="Allowed model 1 agent" class="min-w-0 max-w-40 border border-koma-border bg-koma-bg p-2 text-xs pointer-coarse:min-h-11"><option>Claude</option></select>
      <input aria-label="Allowed model 1 name" class="min-w-0 flex-1 border border-koma-border bg-koma-bg p-2 text-xs" value="sonnet">
      <button type="button" data-slot="button" data-variant="outline" data-size="sm" class="${OUTLINE_BUTTON}">Remove</button>
    </div>
    <label class="flex items-center gap-2">
      <input type="checkbox" aria-label="Enable MCP">
      Enable MCP
    </label>
    <div class="grid grid-cols-2 gap-1">
      <label class="flex items-center gap-2"><input type="checkbox" aria-label="Shared skill a">alpha</label>
      <label class="flex items-center gap-2"><input type="checkbox" aria-label="Shared skill b">beta</label>
      <label class="flex items-center gap-2"><input type="checkbox" aria-label="Shared skill c">gamma</label>
      <label class="flex items-center gap-2"><input type="checkbox" aria-label="Shared skill d">delta</label>
    </div>
    <div class="flex items-center gap-2">
      <strong class="min-w-0 flex-1 truncate">discovered-skill-with-a-long-name</strong>
      <button type="button" data-slot="button" data-variant="outline" data-size="sm" class="${OUTLINE_BUTTON}">Add to draft</button>
    </div>
  </aside>
</div>
<script type="module">
  import "/src/app/styles/globals.css";
  ${existsSync(resolve(WEB, "src/features/orchestration/panelControls.css")) ? 'import "/src/features/orchestration/panelControls.css";' : '/* no panelControls.css on base */'}
  window.__fixtureReady = true;
</script>
</body>
</html>`;

const plugin = {
  name: "agents-controls-fixture",
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      if (req.url?.split("?")[0] === "/__agents-controls.html") {
        res.setHeader("content-type", "text/html; charset=utf-8");
        res.end(fixture);
      } else next();
    });
  },
};

async function measure(page) {
  return page.evaluate(() => {
    const CONTROL =
      '.agents-ui button[data-slot="button"], .agents-ui [role="tab"], .agents-ui select, .agents-ui input:not([type="checkbox"]):not([type="radio"]), .agents-ui summary, .agents-ui label:has(> input[type="checkbox"])';
    const panel = document.querySelector(".agents-ui");
    const ref = document.querySelector("[data-style-reference]");
    const children = [...panel.querySelectorAll(CONTROL)].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const issues = [];

    const round = (n) => Math.round(n * 100) / 100;
    const label = (el) =>
      `${el.tagName.toLowerCase()}${el.getAttribute("data-slot") ? `[${el.getAttribute("data-slot")}]` : ""} "${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 24)}"`;

    function pseudoBox(el) {
      const cs = getComputedStyle(el, "::after");
      if (!cs || cs.content === "none" || cs.content === "normal") return null;
      const er = el.getBoundingClientRect();
      const ec = getComputedStyle(el);
      const padLeft = er.left + parseFloat(ec.borderLeftWidth);
      const padTop = er.top + parseFloat(ec.borderTopWidth);
      const cbW = el.clientWidth;
      const cbH = el.clientHeight;
      const resolve = (v, size) =>
        String(v).endsWith("%") ? (parseFloat(v) / 100) * size : parseFloat(v);
      const width = parseFloat(cs.width);
      const height = parseFloat(cs.height);
      const m = new DOMMatrixReadOnly(cs.transform || "none");
      const x = padLeft + resolve(cs.left, cbW) + m.m41;
      const y = padTop + resolve(cs.top, cbH) + m.m42;
      return { left: x, top: y, right: x + width, bottom: y + height, width, height };
    }

    const ctrl = children.map((el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const tag = el.tagName.toLowerCase();
      const isField =
        tag === "select" ||
        (tag === "input" && !["checkbox", "radio"].includes(el.type));
      const visibleHeight = isField
        ? r.height - parseFloat(cs.borderTopWidth) - parseFloat(cs.borderBottomWidth)
        : r.height;
      const isIcon =
        tag === "button" &&
        (el.getAttribute("data-size")?.startsWith("icon") ||
          (el.children.length === 1 && el.firstElementChild?.tagName.toLowerCase() === "svg"));
      const isControl = tag === "button" || el.getAttribute("role") === "tab";
      return {
        el,
        name: label(el),
        tag,
        isField,
        isIcon,
        isControl,
        rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
        visibleHeight,
        fontSize: parseFloat(cs.fontSize),
        lineHeight: cs.lineHeight,
        paddingLeft: parseFloat(cs.paddingLeft),
        paddingRight: parseFloat(cs.paddingRight),
        radius: cs.borderTopLeftRadius,
        borderTop: parseFloat(cs.borderTopWidth),
        borderBottom: parseFloat(cs.borderBottomWidth),
        marginTop: parseFloat(cs.marginTop),
        marginBottom: parseFloat(cs.marginBottom),
        backgroundClip: cs.backgroundClip,
        boxShadow: cs.boxShadow,
        pseudo: pseudoBox(el),
      };
    });

    const refRadius = ref ? getComputedStyle(ref).borderTopLeftRadius : null;

    for (const c of ctrl) {
      if (Math.abs(c.visibleHeight - 28) > 0.5) {
        issues.push(`${c.name}: visible height ${round(c.visibleHeight)} px, expected 28`);
      }
      if (Math.abs(c.fontSize - 12) > 0.1) {
        issues.push(`${c.name}: font size ${round(c.fontSize)} px, expected 12`);
      }
      if (c.isField) {
        if (!(c.borderTop >= 8 && c.borderBottom >= 8)) {
          issues.push(`${c.name}: transparent border ${c.borderTop}/${c.borderBottom} px, expected 8 above and below`);
        }
        if (!(c.marginTop <= -8 && c.marginBottom <= -8)) {
          issues.push(`${c.name}: margin ${c.marginTop}/${c.marginBottom} px, expected -8`);
        }
        if (c.backgroundClip !== "padding-box") {
          issues.push(`${c.name}: background-clip ${c.backgroundClip}, expected padding-box`);
        }
        if (!c.boxShadow.includes("inset")) {
          issues.push(`${c.name}: no inset line shadow`);
        }
        if (c.pseudo) {
          issues.push(`${c.name}: select/input must not have a ::after`);
        }
      } else if (c.isControl) {
        if (c.isIcon) {
          if (Math.abs(c.paddingLeft) > 0.5 || Math.abs(c.paddingRight) > 0.5) {
            issues.push(`${c.name}: icon side padding ${c.paddingLeft}/${c.paddingRight} px, expected 0`);
          }
        } else if (Math.abs(c.paddingLeft - 10) > 0.5 || Math.abs(c.paddingRight - 10) > 0.5) {
          issues.push(`${c.name}: side padding ${c.paddingLeft}/${c.paddingRight} px, expected 10`);
        }
        if (refRadius && c.radius !== refRadius) {
          issues.push(`${c.name}: radius ${c.radius}, expected rounded-md ${refRadius}`);
        }
      }
    }

    const labelsToWrap = [...panel.querySelectorAll(':scope :is(span, strong)[class~="flex-1"][class~="truncate"]')]
      .filter((el) => !el.closest("button"));
    for (const el of labelsToWrap) {
      const cs = getComputedStyle(el);
      if (cs.whiteSpace !== "normal") {
        issues.push(`label "${el.textContent.trim().slice(0, 24)}" still truncates (white-space ${cs.whiteSpace})`);
      }
      if (el.scrollWidth > el.clientWidth + 1) {
        issues.push(`label "${el.textContent.trim().slice(0, 24)}" is cut off sideways`);
      }
    }

    if (panel.scrollWidth > panel.clientWidth + 1) {
      issues.push(`panel overflows sideways: ${panel.scrollWidth} > ${panel.clientWidth}`);
    }

    const coarse = matchMedia("(pointer: coarse)").matches;
    if (coarse) {
      for (const c of ctrl) {
        const boxes = [c.rect];
        if (c.pseudo) boxes.push(c.pseudo);
        c.touch = {
          left: Math.min(...boxes.map((b) => b.left)),
          top: Math.min(...boxes.map((b) => b.top)),
          right: Math.max(...boxes.map((b) => b.right)),
          bottom: Math.max(...boxes.map((b) => b.bottom)),
        };
        c.touch.width = c.touch.right - c.touch.left;
        c.touch.height = c.touch.bottom - c.touch.top;
        if (c.touch.width < 43.5 || c.touch.height < 43.5) {
          issues.push(`${c.name}: touch area ${round(c.touch.width)} x ${round(c.touch.height)} px, expected at least 44 x 44`);
        }
        if (!c.pseudo && c.tag !== "label" && !c.isField) {
          issues.push(`${c.name}: no ::after touch area`);
        }
      }
      for (let i = 0; i < ctrl.length; i++) {
        for (let j = i + 1; j < ctrl.length; j++) {
          const a = ctrl[i];
          const b = ctrl[j];
          const overlapW = Math.min(a.touch.right, b.touch.right) - Math.max(a.touch.left, b.touch.left);
          const overlapH = Math.min(a.touch.bottom, b.touch.bottom) - Math.max(a.touch.top, b.touch.top);
          if (overlapW > 0.5 && overlapH > 0.5) {
            issues.push(`touch areas overlap: ${a.name} and ${b.name} (${round(overlapW)} x ${round(overlapH)})`);
          }
        }
      }
    }

    return {
      pointer: coarse ? "coarse" : "fine",
      count: ctrl.length,
      visibleHeights: [...new Set(ctrl.map((c) => round(c.visibleHeight)))],
      fontSizes: [...new Set(ctrl.map((c) => round(c.fontSize)))],
      issues: [...new Set(issues)],
    };
  });
}

const server = await createServer({
  configFile: resolve(WEB, "vite.config.ts"),
  root: WEB,
  logLevel: "silent",
  server: {
    host: "127.0.0.1",
    port: 0,
    strictPort: false,
    hmr: false,
    fs: { allow: ALLOWED },
  },
  plugins: [plugin],
});
await server.listen();
const address = server.httpServer.address();
const port = typeof address === "object" && address ? address.port : null;
if (!port || [1420, 1421, 7681, 8681].includes(port)) {
  await server.close();
  throw new Error(`refusing to use port ${port}`);
}
const url = `http://127.0.0.1:${port}/__agents-controls.html`;

if (OUT) mkdirSync(OUT, { recursive: true });

let failed = false;
const browser = await chromium.launch({ headless: true });
try {
  const cases = [
    { width: 1440, coarse: false },
    { width: 1440, coarse: true },
    { width: 390, coarse: false },
    { width: 390, coarse: true },
  ];
  for (const c of cases) {
    const context = await browser.newContext({
      viewport: { width: c.width, height: 1400 },
      hasTouch: c.coarse,
      deviceScaleFactor: 1.25,
    });
    const page = await context.newPage();
    page.on("pageerror", (e) => {
      failed = true;
      console.log(`[${c.coarse ? "coarse" : "fine"} ${c.width}] page error: ${e.message}`);
    });
    await page.goto(url);
    await page.waitForFunction(() => window.__fixtureReady === true);
    await page.waitForFunction(
      () => {
        const el = document.querySelector("[data-style-reference]");
        return el && getComputedStyle(el).borderTopLeftRadius !== "0px";
      },
      undefined,
      { timeout: 15000 },
    );
    const result = await measure(page);
    const expectedPointer = c.coarse ? "coarse" : "fine";
    const prefix = `[${result.pointer} ${c.width} dpr 1.25]`;
    console.log(
      `${prefix} ${result.count} controls; heights ${result.visibleHeights.join(",")}; fonts ${result.fontSizes.join(",")}; ${result.issues.length} issue(s)`,
    );
    if (result.pointer !== expectedPointer) {
      failed = true;
      console.log(`${prefix} emulated pointer is ${result.pointer}, expected ${expectedPointer}`);
    }
    for (const issue of result.issues) console.log(`${prefix} ${issue}`);
    if (result.issues.length) failed = true;
    if (OUT) {
      const name = `${result.pointer}-${c.width}.png`;
      await page.locator(".agents-ui").screenshot({ path: resolve(OUT, name) });
    }
    await context.close();
  }
} finally {
  await browser.close();
  await server.close();
}

if (failed) {
  console.log("FAIL");
  process.exit(1);
}
console.log("PASS");
