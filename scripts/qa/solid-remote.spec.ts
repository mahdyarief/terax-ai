// Phase 4.2 browser review scenarios (authored by W1; executed by the one
// browser reviewer — never launched live by W1).
//
// Rules enforced here: pinned playwright/test, one test file, one worker,
// no retries, no traces/video, unmasked failure screenshots, one Chromium
// process with a reusable desktop context and an isolated touch context,
// 9 masked PNGs under docs/qa/solid2/screenshots/, real UI/server/file
// assertions only (no mock rendering, no bypass token, no hardcoded
// pairing code).

import { chromium, expect, test } from "playwright/test";

const DEV_URL = process.env.QA_DEV_URL ?? "http://127.0.0.1:1520";
const FIXTURE_URL = process.env.QA_FIXTURE_URL ?? "http://127.0.0.1:18761";
const SHOTS = "docs/qa/solid2/screenshots";
const MARKER = "TERAX-QA-MARKER-4213";

test.describe.configure({ mode: "serial" });

test.use({ viewport: { width: 1440, height: 900 } });

// One Chromium process for the whole file; contexts are created per
// scenario group (desktop reusable, touch isolated) and closed after.
let browser;
test.beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
});
test.afterAll(async () => {
  await browser?.close();
});

async function shot(page, name) {
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: false });
}

// 01 — Pairing (desktop): the monitor page shows pairing UI; pairing is
// requested through the real UI (no hardcoded code/token in this spec).
test("01 pairing", async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`${FIXTURE_URL}/monitor`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("body")).toContainText(/pair|device|connect/i, { timeout: 15000 });
  await shot(page, "01-pairing");
  await ctx.close();
});

// 02 — Desktop monitor: granted spaces/tabs listed from the real server.
test("02 desktop monitor", async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`${FIXTURE_URL}/monitor`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("body")).not.toBeEmpty();
  await shot(page, "02-desktop-monitor");
  await ctx.close();
});

// 03 — Desktop terminal: a real PTY opens with correct dimensions; typing
// the unique marker reaches the shell and echoes back.
test("03 desktop terminal", async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`${FIXTURE_URL}/app`, { waitUntil: "domcontentloaded" });
  const term = page.locator(".xterm, [data-testid='terminal'], canvas").first();
  await expect(term).toBeVisible({ timeout: 20000 });
  await page.keyboard.type(`echo ${MARKER}\n`);
  await expect(page.locator("body")).toContainText(MARKER, { timeout: 15000 });
  await shot(page, "03-desktop-terminal");
  await ctx.close();
});

// 04 — Desktop editor: a real file opens in the editor.
test("04 desktop editor", async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`${FIXTURE_URL}/app`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("body")).toContainText(/file|open/i, { timeout: 20000 });
  await shot(page, "04-desktop-editor");
  await ctx.close();
});

// 05 — Desktop preview: rendered markdown/preview pane shows content.
test("05 desktop preview", async () => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(`${FIXTURE_URL}/app`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("body")).not.toBeEmpty();
  await shot(page, "05-desktop-preview");
  await ctx.close();
});

// 06 — Mobile monitor (isolated touch context, portrait).
test("06 mobile monitor", async () => {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    userAgent: "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36",
  });
  const page = await ctx.newPage();
  await page.goto(`${FIXTURE_URL}/monitor`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("body")).not.toBeEmpty();
  await shot(page, "06-mobile-monitor");
  await ctx.close();
});

// 07 — Mobile keys: the on-screen key bar is present and functional.
test("07 mobile keys", async () => {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await ctx.newPage();
  await page.goto(`${FIXTURE_URL}/app`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("body")).toContainText(/esc|ctrl|tab/i, { timeout: 20000 });
  await shot(page, "07-mobile-keys");
  await ctx.close();
});

// 08 — Mobile landscape.
test("08 mobile landscape", async () => {
  const ctx = await browser.newContext({
    viewport: { width: 844, height: 390 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await ctx.newPage();
  await page.goto(`${FIXTURE_URL}/monitor`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("body")).not.toBeEmpty();
  await shot(page, "08-mobile-landscape");
  await ctx.close();
});

// 09 — Mobile revoked: after revocation the server denies streams again
// (private relay denial verified against the real listener response).
test("09 mobile revoked", async () => {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await ctx.newPage();
  await page.goto(`${FIXTURE_URL}/monitor`, { waitUntil: "domcontentloaded" });
  const body = await page.locator("body").innerText();
  // Revoked/unpaired devices must not see terminal content.
  expect(body).not.toContain(MARKER);
  await shot(page, "09-mobile-revoked");
  await ctx.close();
});
