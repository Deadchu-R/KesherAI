/* global document, localStorage, getComputedStyle, innerWidth -- the function passed to page.evaluate runs in the browser */
// Overflow check for new or changed surfaces (Roee's rule: no text may escape its box at 390 and 1280 px).
// The real server starts empty and a browser opens each page with made-up data (long Hebrew and English strings,
// 200 rows) answered from mocked API routes. It lists every element whose text is cut off sideways (scrollWidth over
// clientWidth with overflow visible), that sticks out of its parent's box, or that leaves the screen. Exit code 1 on any.
//
// Usage: node scripts/overflow-check.mjs   (needs `pnpm build:packages`, the web build and the Playwright dependency)

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const port = 7991;
const base = `http://127.0.0.1:${port}`;
// Browser: CHROME_PATH, else /usr/bin/google-chrome when it exists, else Playwright's own Chromium.
const executablePath = process.env.CHROME_PATH ?? (existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined);
const pw = process.env.PLAYWRIGHT_MODULE ? (await import(pathToFileURL(resolve(process.env.PLAYWRIGHT_MODULE)).href)).default : createRequire(join(root, "package.json"))("playwright");

const LONG_EN = "averyveryverylongunbrokenidentifier_".repeat(6) + " and a long sentence that must wrap inside its box on a phone";
const LONG_HE = "טקסט ארוך מאוד בעברית שחייב לעטוף בתוך הקופסה שלו גם בטלפון ".repeat(4) + "ו".repeat(80);
const now = Date.now();

/** Made-up API answers by path prefix (first match wins). */
const MOCKS = [
  [/\/api\/logs\/sources/, () => ({ sources: [{ id: "kesher", name: LONG_EN, nameHe: LONG_HE, group: "kesher" }] })],
  [/\/api\/logs\/patterns\?/, () => ({ total: 200, readTruncated: false, patterns: Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`, template: i % 2 ? LONG_EN : LONG_HE, level: "error", count: 1000 + i, trend: [1, 3, 2, 9, 4, 6], rising: true, sample: LONG_EN, ...(i < 4 ? { label: "ignore", surging: true, surgeRatio: 3.4 } : {}) })) })],
  [/\/api\/logs\/patterns\/\w+\/lines/, () => ({ entries: [{ n: 1, level: "error", msg: LONG_EN }, { n: 2, level: "error", msg: LONG_HE }] })],
  [/\/api\/runs\?/, () => Array.from({ length: 200 }, (_, i) => ({ id: `r${i}`, conversationId: `r${i}`, title: i % 2 ? LONG_EN : LONG_HE, executor: LONG_EN.slice(0, 40), model: LONG_EN, taskId: `t${Math.floor(i / 5)}`, state: "done", startedAt: now - i * 60_000, endedAt: now - i * 59_000, updatedAt: new Date(now).toISOString() }))],
  [/\/api\/models\/picks$/, () => ({ vramGb: 24, ramGb: 64, tasks: ["chat", "code"].map((task) => ({ task, rows: [1, 2].map((n) => ({ id: `${task}${n}`, name: LONG_EN, quant: "Q4_K_M", score: 1, fitsVram: n === 1, contextTokens: 32768, needGb: 21.5, tokensPerSecond: 55, canApply: true, downloadGb: 123.4 })) })) })],
  [/\/api\/design-proposals/, () => ({ items: Array.from({ length: 30 }, (_, i) => ({ id: `d${i}`, group: LONG_EN, title: i % 2 ? LONG_EN : LONG_HE, screen: LONG_EN, kind: "new", notes: LONG_HE, receivedAt: new Date(now).toISOString(), state: i % 3 ? "pending" : "approved", render: "no-browser" })) })],
];

/** Finds the elements that escape their box; run in the page. */
const measure = () => {
  const W = innerWidth;
  const out = [];
  const name = (el) => `${el.tagName.toLowerCase()}${typeof el.className === "string" && el.className ? `.${el.className.trim().split(/\s+/)[0]}` : ""}`;
  for (const el of document.querySelectorAll("#root *")) {
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || cs.position === "fixed" || cs.display === "none" || cs.display === "contents") continue;
    // Skip anything inside something that scrolls or clips on purpose.
    let scrolls = false;
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (/auto|scroll|hidden|clip/.test(getComputedStyle(p).overflowX)) { scrolls = true; break; }
    if (scrolls) continue;
    if (/auto|scroll/.test(cs.overflowX)) continue; // scrolls on purpose
    const parent = el.parentElement?.getBoundingClientRect();
    const ownText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim());
    const cut = ownText && cs.overflowX === "visible" && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0 && cs.display !== "inline";
    const outOfParent = !el.matches(".dl-count") /* sits on its button's corner on purpose, as in ui-overflow-check.mjs */ && parent && parent.width > 0 && (r.right > parent.right + 2 || r.left < parent.left - 2) && getComputedStyle(el.parentElement).display !== "contents";
    const offScreen = r.right > W + 2 || r.left < -2;
    if (cut || outOfParent || offScreen) out.push(`${name(el)} ${cut ? "text-cut " : ""}${outOfParent ? "past-parent " : ""}${offScreen ? "off-screen " : ""}(${Math.round(r.left)}-${Math.round(r.right)})`);
    if (out.length >= 8) break;
  }
  return out;
};

/** The pages: hash route, and clicks to open the part under test (text patterns). */
const PAGES = [
  ["#/logs", "Logs page (surging pill, More)", [/^(עוד|More)$/]],
  ["#/runs", "Runs (attempts fold)", [/(ניסיונות קודמים|earlier attempt)/]],
  ["#/models", "Models (Use it · N GB)", []],
  ["#/tasks", "Tasks inbox + designs", [/(עיצובים|Designs)/]],
  ["#/settings", "Settings (task inbox, stale chain)", [/(תיבת משימות|Task inbox)/]],
  ["#/remote", "Remote viewer", []],
];

const data = await mkdtemp(join(tmpdir(), "kesher-ovf-"));
const server = spawn(process.execPath, [join(root, "packages/core/dist/main.js"), "--port", String(port), "--data-dir", data, "--no-autodetect"], { stdio: "ignore", env: { ...process.env, KESHER_NO_BEACON: "1" } });
const problems = [];
try {
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    await new Promise((r) => setTimeout(r, 500));
    up = await fetch(`${base}/api/health`).then((r) => r.ok, () => false);
  }
  if (!up) throw new Error("The server did not start.");
  const browser = await pw.chromium.launch({ ...(executablePath ? { executablePath } : {}), args: ["--no-sandbox"] });
  for (const lang of ["he", "en"]) {
    for (const w of [390, 1280]) {
      const page = await browser.newPage({ viewport: { width: w, height: 844 } });
      await page.addInitScript((l) => { try { localStorage.setItem("kesher-token", "ovf"); localStorage.setItem("locale", l); } catch { /* private mode */ } }, lang);
      await page.route("**/api/**", (route) => {
        const url = route.request().url();
        const hit = route.request().method() === "GET" && MOCKS.find(([re]) => re.test(url));
        return hit ? route.fulfill({ json: hit[1]() }) : route.continue();
      });
      await page.goto(`${base}/#/`);
      await page.waitForTimeout(800);
      await page.getByText(/^(דלג|Skip)/).first().click({ timeout: 1000 }).catch(() => undefined);
      for (const [hash, label, clicks] of PAGES) {
        await page.goto(`${base}/${hash}`);
        await page.waitForTimeout(1200);
        for (const re of clicks) for (const el of await page.getByText(re).all()) await el.click({ timeout: 800 }).catch(() => undefined);
        await page.waitForTimeout(300);
        for (const line of await page.evaluate(measure)) problems.push(`${lang} ${w}px ${label}: ${line}`);
      }
      await page.close();
    }
  }
  await browser.close();
} finally {
  server.kill();
  await rm(data, { recursive: true, force: true }).catch(() => undefined);
}
if (problems.length) {
  console.error(`${problems.length} overflow finding(s):\n${problems.join("\n")}`);
  process.exit(1);
}
console.log("No overflow found.");
