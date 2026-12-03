/* global window, document, localStorage, getComputedStyle, requestAnimationFrame, innerHeight, innerWidth -- the functions passed to page.evaluate run in the browser */
// Dual-viewport RTL/LTR Playwright CI checks: captures 1280x800 and 390x844 snapshots in both LTR and RTL directions.
// Usage: node apps/bilingual-viewport-check.mjs [outDir]   (needs `pnpm build:packages` and the web build)

import { spawn } from "node:child_process";
import { mkdir, mkdtemp } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const out = resolve(process.argv[2] ?? join(root, "bilingual-viewport-check"));
const port = 7991;
const base = `http://127.0.0.1:${port}`;

/** The screens to open (hash routes). */
const PAGES = ["#/", "#/code", "#/games", "#/unity", "#/godot", "#/unreal", "#/models", "#/personas", "#/knowledge", "#/pages", "#/images", "#/connections", "#/updates", "#/apps", "#/nodes", "#/pipelines", "#/watch", "#/settings", "#/canvas", "#/tasks", "#/study"];

const load = async () => {
 if (process.env.PLAYWRIGHT_MODULE) return (await import(process.env.PLAYWRIGHT_MODULE)).default;
 return createRequire(join(root, "package.json"))("playwright");
};

const pw = await load();
await mkdir(out, { recursive: true });
const data = await mkdtemp(join(tmpdir(), "kesher-bidi-"));
const server = spawn(process.execPath, [join(root, "packages/core/dist/main.js"), "--port", String(port), "--data-dir", data, "--no-autodetect"], { stdio: "ignore", env: { ...process.env, KESHER_NO_BEACON: "1" } });
const problems = [];
try {
 let up = false;
 for (let i = 0; i < 60 && !up; i++) {
  await new Promise((r) => setTimeout(r, 500));
  up = await fetch(`${base}/api/health`).then((r) => r.ok, () => false);
 }
 if (!up) throw new Error("The server did not start.");
 const browser = await pw.chromium.launch();
 // Dual-viewport RTL/LTR: 1280x800 and 390x844, each in LTR and RTL.
 const viewports = [
  { w: 1280, h: 800, name: "computer-ltr", dir: "ltr" },
  { w: 1280, h: 800, name: "computer-rtl", dir: "rtl" },
  { w: 390, h: 844, name: "phone-ltr", dir: "ltr" },
  { w: 390, h: 844, name: "phone-rtl", dir: "rtl" },
 ];
 for (const { w, h, name, dir } of viewports) {
  const page = await browser.newPage({ viewport: { width: w, height: h }, ...(name.includes("computer") ? { bypassCSP: true } : {}) });
  if (dir === "rtl") await page.addInitScript(() => { document.documentElement.dir = "rtl"; });
  let current = "";
  page.on("pageerror", (e) => problems.push(`${name} ${current}: page error: ${e.message}`));
  page.on("console", (m) => {
   if (m.type() === "error" && !/Failed to load resource|favicon|404|503/.test(m.text())) problems.push(`${name} ${current}: console: ${m.text().slice(0, 200)}`);
  });
  if (name.includes("phone")) await page.addInitScript(() => { try { localStorage.setItem("kesher-token", "bidi-check"); } catch { /* private mode */ } });
  await page.goto(`${base}/#/`);
  await page.waitForTimeout(1200);
  // Skip welcome dialog.
  await page.getByText(/^(דלג|Skip)/).first().click({ timeout: 1500 }).catch(() => undefined);
  for (const p of PAGES) {
   current = p;
   await page.goto(`${base}/${p}`);
   await page.waitForTimeout(1200);
   // Check for horizontal overflow.
   const measured = await page.evaluate(() => {
    const W = window.innerWidth;
    const clipped = (el) => {
     for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const o = getComputedStyle(p).overflowX;
      if (o === "auto" || o === "scroll" || o === "hidden" || o === "clip") return true;
     }
     return false;
    };
    const bad = [];
    for (const el of document.body.querySelectorAll("*")) {
     const r = el.getBoundingClientRect();
     if (!r.width || !r.height || getComputedStyle(el).position === "fixed") continue;
     if ((r.right > W + 2 || r.left < -2) && !clipped(el)) bad.push(`${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? `.${el.className.split(" ")[0]}` : ""} (${Math.round(r.left)}–${Math.round(r.right)})`);
     if (bad.length >= 3) break;
    }
    return { wide: document.documentElement.scrollWidth - W, bad };
   });
   if (measured.wide > 2) problems.push(`${name} ${p}: the page is ${measured.wide}px wider than the screen`);
   if (measured.bad.length) problems.push(`${name} ${p}: past the screen's edge: ${measured.bad.join(", ")}`);
   const file = `${name}-${p.replace(/^#\//, "").replace(/[^\w-]+/g, "_") || "home"}.png`;
   await page.screenshot({ path: join(out, file) });
  }
  await page.close();
 }
 await browser.close();
} catch (e) {
 problems.push(`The check could not run: ${e.message}`);
} finally {
 server.kill();
}
if (problems.length) {
 console.error(`Bilingual viewport check: ${problems.length} problem(s)\n${problems.map((p) => `- ${p}`).join("\n")}\nPictures: ${out}`);
 process.exit(1);
}
console.log(`Bilingual viewport check passed (pictures in ${out}).`);
process.exit(0);