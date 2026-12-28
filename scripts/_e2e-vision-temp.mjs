/*
 * Temp harness: feeds a synthetic Y4M cube clip as the phone camera and checks whether
 * the browser pipeline calibrates and reports the scripted moves to a fake "source".
 * Usage: node scripts/_e2e-vision-temp.mjs <clip.y4m> <scramble> <move,move,...> [timeoutMs]
 */
import { chromium } from "playwright";
import { createRequire } from "node:module";

const require = createRequire("C:/Users/USUARIO/Downloads/turnlab/Turnlab/package.json");
const WebSocket = require("ws");

const clip = process.argv[2];
const scramble = process.argv[3];
const expectedMoves = (process.argv[4] || "").split(",").filter(Boolean);
const waitMs = Number(process.argv[5] || 30000);
const BASE = "http://localhost:8787";
const ROOM = "VIS" + String(Math.floor(1000 + Math.random() * 9000));

const browser = await chromium.launch({
  args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-video-capture=${clip}`],
});
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await ctx.grantPermissions(["camera"], { origin: BASE });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror " + String(e).slice(0, 300)));
page.on("console", (m) => {
  if (m.type() === "error" && !/Failed to load resource.*404/.test(m.text())) errors.push("console " + m.text().slice(0, 200));
});

const detected = [];
const statuses = [];
let lastStatus = "";
const ws = new WebSocket(`ws://localhost:8787/ws?room=${ROOM}&role=source&name=TestSource`);
await new Promise((res, rej) => {
  ws.once("open", res);
  ws.once("error", rej);
});
ws.on("message", (raw) => {
  let m;
  try {
    m = JSON.parse(String(raw));
  } catch {
    return;
  }
  if (m.type === "camera-status") statuses.push(m);
  if (m.type === "move") detected.push(m.move);
});

try {
  await page.goto(`${BASE}/?room=${ROOM}&role=camera#/connect`, { waitUntil: "domcontentloaded" });
  const btn = page.getByRole("button", { name: /Activar cámara/i });
  await btn.waitFor({ timeout: 15000 });
  await page.waitForFunction(() => {
    const b = [...document.querySelectorAll("button")].find((x) => /Activar cámara/i.test(x.textContent || ""));
    return b && !b.disabled;
  }, { timeout: 15000 });
  const tOpen = Date.now();
  await btn.click();
  await page.locator(".camera-status").filter({ hasText: /Cámara activa|Solve en curso/i }).waitFor({ timeout: 15000 });
  console.log("camera active after", Date.now() - tOpen, "ms");
  // Tell the phone a solve started.
  ws.send(JSON.stringify({ type: "start", event: "333", scramble }));
  console.log("sent start with scramble:", scramble);
  const t0 = Date.now();
  let shot = false;
  while (Date.now() - t0 < waitMs) {
    await page.waitForTimeout(200);
    const st = await page.locator(".camera-status").innerText().catch(() => "");
    if (st !== lastStatus) {
      lastStatus = st;
      console.log(`[+${((Date.now() - t0) / 1000).toFixed(1)}s] phone: ${st}`);
    }
    if (!shot && /Colores calibrados|Giro detectado|Aún no se reconoce/.test(st)) {
      shot = true;
      await page.screenshot({ path: "C:/Users/USUARIO/AppData/Local/Temp/opencode/vision-phone.png" });
    }
    if (detected.length >= expectedMoves.length) break;
  }
  await page.screenshot({ path: "C:/Users/USUARIO/AppData/Local/Temp/opencode/vision-phone-end.png" });
  const movesTxt = await page.locator(".camera-moves code").innerText().catch(() => "");
  console.log("phone moves:", movesTxt);
} catch (e) {
  console.log("HARNESS ERROR", String(e && e.stack ? e.stack : e).slice(0, 600));
  await page.screenshot({ path: "C:/Users/USUARIO/AppData/Local/Temp/opencode/vision-phone-error.png" }).catch(() => {});
}
console.log("statuses:", statuses.map((s) => `${s.state}${s.calibrated ? "*" : ""}(m${s.moves ?? 0})`).join(" ").slice(0, 400));
console.log("detected:", detected.join(" "));
console.log("expected:", expectedMoves.join(" "));
const pass = expectedMoves.every((m, i) => detected[i] === m) && detected.length === expectedMoves.length;
console.log(pass ? "PASS" : "FAIL");
if (errors.length) console.log("errors:", [...new Set(errors)].slice(0, 6).join(" | "));
ws.close();
await browser.close();
process.exit(pass ? 0 : 1);
