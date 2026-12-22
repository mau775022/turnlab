// UI verification with Playwright: screenshots + basic interaction checks.
// Usage: node scripts/verify-ui.mjs [baseUrl]
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const base = process.argv[2] || "http://localhost:8787";
const outDir = process.argv[3] || path.join(process.cwd(), "shots");
fs.mkdirSync(outDir, { recursive: true });

const report = { base, errors: [], checks: [], pages: {} };
const shot = async (page, name, fullPage = true) => {
  await page.screenshot({ path: path.join(outDir, `${name}.png`), fullPage });
};

const browser = await chromium.launch();

async function newPage(viewport) {
  const ctx = await browser.newContext({ viewport, colorScheme: "dark", deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on("console", (msg) => {
    if (msg.type() === "error") report.errors.push(`[console] ${msg.text().slice(0, 300)}`);
  });
  page.on("pageerror", (err) => report.errors.push(`[pageerror] ${String(err).slice(0, 400)}`));
  page.on("requestfailed", (req) => {
    const f = req.failure();
    report.errors.push(`[requestfailed] ${req.url()} ${f ? f.errorText : ""}`);
  });
  return { ctx, page };
}

async function overflowInfo(page) {
  return page.evaluate(() => {
    const de = document.documentElement;
    const vw = window.innerWidth;
    const offenders = [];
    for (const el of document.querySelectorAll("body *")) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && (r.right > vw + 1.5 || r.left < -1.5)) {
        const cs = getComputedStyle(el);
        if (cs.position === "fixed") continue;
        // skip elements inside a horizontally scrollable ancestor
        let p = el.parentElement;
        let scrollable = false;
        while (p && p !== document.body) {
          const pcs = getComputedStyle(p);
          if (/(auto|scroll|hidden)/.test(pcs.overflowX) && p.scrollWidth > p.clientWidth + 1) {
            scrollable = true;
            break;
          }
          p = p.parentElement;
        }
        if (scrollable) continue;
        offenders.push(`${el.tagName.toLowerCase()}.${String(el.className).split(" ").slice(0, 2).join(".")} [${Math.round(r.left)}..${Math.round(r.right)}]`);
        if (offenders.length > 12) break;
      }
    }
    return { scrollWidth: de.scrollWidth, innerWidth: vw, offenders };
  });
}

/* ---------------------------- Desktop ---------------------------- */

const { ctx: dctx, page: dpage } = await newPage({ width: 1440, height: 900 });

await dpage.goto(`${base}/#/solve`, { waitUntil: "domcontentloaded" });
await dpage.waitForSelector(".timer-time", { timeout: 20000 });
// Wait for the scramble (cubing wasm worker may take a moment, fallback is instant).
let scrambleKind = "none";
try {
  await dpage.waitForFunction(
    () => document.querySelectorAll(".sc-token").length >= 5 || (document.querySelector(".scramble-placeholder") && !document.querySelector(".scramble-text.loading")),
    null,
    { timeout: 20000 },
  );
  scrambleKind = (await dpage.locator(".sc-token").count()) >= 5 ? "tokens" : "placeholder";
} catch {
  scrambleKind = "timeout";
}
report.pages["solve.scramble"] = scrambleKind;
report.pages["solve.scrambleText"] = (await dpage.locator(".scramble-text").innerText()).replace(/\s+/g, " ").slice(0, 160);
await dpage.waitForTimeout(1200);
await shot(dpage, "desktop-01-solve");

const canvasInfo = await dpage.evaluate(() => {
  const c = document.querySelector(".cube3d-layer canvas");
  if (!c) return null;
  const r = c.getBoundingClientRect();
  return { w: Math.round(r.width), h: Math.round(r.height), bw: c.width, bh: c.height };
});
report.pages["solve.canvas"] = canvasInfo;
report.pages["solve.overflow"] = await overflowInfo(dpage);

// ---- Timer: Space start / stop with keyboard
await dpage.locator("body").click({ position: { x: 5, y: 5 } });
await dpage.keyboard.press("Space");
await dpage.waitForTimeout(700);
const runningText = await dpage.locator(".timer-time").innerText();
const runningClass = await dpage.locator(".timer-display").getAttribute("class");
await shot(dpage, "desktop-02-solve-running");
await dpage.keyboard.press("Space");
await dpage.waitForTimeout(500);
const stoppedText = await dpage.locator(".timer-time").innerText();
const countText = await dpage.locator(".session-chip-count").first().innerText().catch(() => "n/a");
report.checks.push({ name: "timer space start/stop", runningText, runningClass, stoppedText, countText });
await shot(dpage, "desktop-03-solve-finished");

// ---- Open the solve detail modal (click first row) if present
const row = dpage.locator(".solve-table tbody tr").first();
if ((await row.count()) > 0) {
  await row.click();
  await dpage.waitForTimeout(700);
  await shot(dpage, "desktop-04-solve-detail");
  report.pages["solve.detailOpen"] = await dpage.locator(".modal").count();
  await dpage.keyboard.press("Escape");
  await dpage.waitForTimeout(300);
} else {
  report.pages["solve.detailOpen"] = "no rows";
}

// ---- Event picker
await dpage.locator(".event-switch").click();
await dpage.waitForTimeout(400);
await shot(dpage, "desktop-05-event-picker", false);
const optionCount = await dpage.locator(".event-option").count();
report.pages["events.count"] = optionCount;
const sq1 = dpage.locator(".event-option", { hasText: "Square-1" }).first();
if ((await sq1.count()) > 0) {
  await sq1.click();
  await dpage.waitForTimeout(1200);
  await shot(dpage, "desktop-06-solve-sq1");
  report.pages["solve.eventAfterPick"] = await dpage.locator(".event-switch-name").innerText();
  // back to 3x3
  await dpage.locator(".event-switch").click();
  await dpage.waitForTimeout(300);
  await dpage.locator(".event-option", { hasText: "3x3x3" }).first().click();
  await dpage.waitForTimeout(800);
} else {
  report.errors.push("[verify] Square-1 option not found in event picker");
  await dpage.keyboard.press("Escape");
}

// ---- Routes
for (const [route, name] of [
  ["sessions", "desktop-07-sessions"],
  ["video", "desktop-08-video"],
  ["connect", "desktop-09-connect"],
  ["settings", "desktop-10-settings"],
]) {
  await dpage.goto(`${base}/#/${route}`, { waitUntil: "domcontentloaded" });
  await dpage.waitForTimeout(900);
  await shot(dpage, name);
  report.pages[`${route}.overflow`] = await overflowInfo(dpage);
  report.pages[`${route}.h1`] = await dpage.locator("h1").first().innerText().catch(() => "n/a");
}

// ---- Settings: switch accent then verify persisted class/attr
const accentBtns = dpage.locator(".accent-option");
report.pages["settings.accentOptions"] = await accentBtns.count();
if ((await accentBtns.count()) > 1) {
  await accentBtns.nth(1).click();
  await dpage.waitForTimeout(500);
  await shot(dpage, "desktop-11-settings-accent");
}

// ---- Sessions: open manual log modal
await dpage.goto(`${base}/#/sessions`, { waitUntil: "domcontentloaded" });
await dpage.waitForTimeout(700);
const logBtn = dpage.locator("button", { hasText: /Registrar|Añadir|manual/i }).first();
if ((await logBtn.count()) > 0) {
  await logBtn.click();
  await dpage.waitForTimeout(500);
  await shot(dpage, "desktop-12-sessions-log-modal", false);
  await dpage.keyboard.press("Escape");
  await dpage.waitForTimeout(300);
}

// ---- Connect: expand first FAQ
await dpage.goto(`${base}/#/connect`, { waitUntil: "domcontentloaded" });
await dpage.waitForTimeout(600);
const faq = dpage.locator(".faq-q").first();
if ((await faq.count()) > 0) {
  await faq.click();
  await dpage.waitForTimeout(500);
  await shot(dpage, "desktop-13-connect-faq");
}

await dctx.close();

/* ---------------------------- Mobile ---------------------------- */

const { ctx: mctx, page: mpage } = await newPage({ width: 390, height: 844 });
await mpage.goto(`${base}/#/solve`, { waitUntil: "domcontentloaded" });
await mpage.waitForSelector(".timer-time", { timeout: 20000 });
await mpage.waitForTimeout(2500);
await shot(mpage, "mobile-01-solve");
report.pages["mobile.solve.overflow"] = await overflowInfo(mpage);

for (const [route, name] of [
  ["sessions", "mobile-02-sessions"],
  ["video", "mobile-03-video"],
  ["connect", "mobile-04-connect"],
  ["settings", "mobile-05-settings"],
]) {
  await mpage.goto(`${base}/#/${route}`, { waitUntil: "domcontentloaded" });
  await mpage.waitForTimeout(900);
  await shot(mpage, name);
  report.pages[`mobile.${route}.overflow`] = await overflowInfo(mpage);
}

// mobile event picker
await mpage.goto(`${base}/#/solve`, { waitUntil: "domcontentloaded" });
await mpage.waitForTimeout(800);
await mpage.locator(".event-switch").click();
await mpage.waitForTimeout(400);
await shot(mpage, "mobile-06-event-picker", false);
await mpage.keyboard.press("Escape");

await mctx.close();
await browser.close();

fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
