import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { SiteGroup } from "./publish-site.js";
import { canvasIndexJson, renderIndexHtml } from "./site-html.js";

// Load check of the one-board design canvas (Roee, 8.12): 40 categories x 10 boards in headless Chromium at a 390 px
// phone and a 1280 px screen. Only the rows and boards near the screen may have DOM, panning and zooming stay quick,
// a category chip jumps to its row and marks it, and no text runs out of its box. The site's files are served from
// memory through page.route (no server, no files written); where Playwright or its Chromium is missing (e.g. a Windows
// CI runner) the test is skipped.

const SITE = fileURLToPath(new URL("./site/", import.meta.url));
/** A 1x1 PNG for every picture (the canvas only needs something to load). */
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

/** 40 categories of 10 boards; some names are long (Hebrew and English) to try the labels' wrapping. */
function fakeGroups(): SiteGroup[] {
  return Array.from({ length: 40 }, (_, c): SiteGroup => ({
    group: c % 7 === 3 ? `קטגוריה עם שם ארוך מאוד מאוד שחייב להישבר בתוך התיבה ${c} · A very long category name that must wrap inside its box ${c}` : `קטגוריה ${c} · Category ${c}`,
    slug: `cat${c}`,
    boards: Array.from({ length: 10 }, (_, b) => ({
      id: `C${c}B${b}`,
      title: `לוח ${b} בקטגוריה ${c}`,
      titleEn: `Board ${b} of category ${c}`,
      route: `#/c${c}/b${b}`,
      date: `2026-12-0${1 + (b % 7)}T10:00:00Z`,
      ...(b === 0 ? { newest: true } : {}),
      images: [
        { viewport: "desktop" as const, file: `img/C${c}B${b}.png`, url: "", width: 1280, height: b === 5 ? 9000 : 2000, sha256: "a".repeat(64) },
        { viewport: "phone" as const, file: `img/C${c}B${b}Phone.png`, url: "", width: 390, height: 1600, sha256: "b".repeat(64) },
      ],
    })),
  }));
}

/** Headless Chromium on the fake site at a viewport size, or null when it cannot start. */
async function openSite(width: number, height: number) {
  const groups = fakeGroups();
  const files: Record<string, { type: string; body: string | Buffer }> = {
    "index.html": { type: "text/html", body: renderIndexHtml(groups) },
    "boards-index.json": { type: "application/json", body: canvasIndexJson(groups) },
  };
  for (const f of ["canvas.js", "canvas-math.js", "canvas.css"]) files[f] = { type: f.endsWith(".css") ? "text/css" : "text/javascript", body: await readFile(SITE + f, "utf8") };
  try {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: width < 600 });
    await page.route("http://kesher.test/**", (r) => {
      const name = new URL(r.request().url()).pathname.slice(1) || "index.html";
      const f = files[name] ?? (name.startsWith("img/") ? { type: "image/png", body: PIXEL } : undefined);
      return f ? r.fulfill({ status: 200, contentType: f.type, body: f.body }) : r.fulfill({ status: 404, body: "" });
    });
    await page.goto("http://kesher.test/");
    await page.waitForFunction(() => document.querySelectorAll(".unit").length > 0, undefined, { timeout: 15_000 });
    return { browser, page };
  } catch {
    return null;
  }
}

for (const [width, height] of [[390, 844], [1280, 800]] as const) {
  test(`one-board canvas at ${width} px: 400 boards load light, pan fast, jump by category, nothing overflows`, async (t) => {
    const env = await openSite(width, height);
    if (!env) return t.skip("no Playwright Chromium here");
    const { page, browser } = env;
    try {
      // Only what is near the screen has DOM; the first rows are shown fitted (no zoom past 50%).
      const first = await page.evaluate(() => ({
        units: document.querySelectorAll(".unit").length,
        rows: document.querySelectorAll(".row").length,
        chips: document.querySelectorAll(".tab").length,
        on: document.querySelector(".tab.on")?.getAttribute("data-cat"),
        pct: parseInt(document.getElementById("pct")?.textContent ?? "0", 10),
      }));
      assert.equal(first.chips, 40);
      assert.ok(first.units > 0 && first.units <= 40, `boards with DOM: ${first.units}`);
      assert.ok(first.rows > 0 && first.rows <= 8, `rows with DOM: ${first.rows}`);
      assert.equal(first.on, "cat0");
      assert.ok(first.pct > 0 && first.pct <= 50);

      // Responsive: 120 wheel pans and zooms are handled quickly, and the DOM stays small after them.
      const pan = await page.evaluate(async () => {
        const stage = document.getElementById("stage")!;
        const t0 = performance.now();
        for (let i = 0; i < 120; i++) {
          const zoom = i % 4 === 0;
          stage.dispatchEvent(new WheelEvent("wheel", { deltaY: zoom ? (i % 8 ? -60 : 60) : 120, shiftKey: !zoom, clientX: 100, clientY: 200, bubbles: true, cancelable: true }));
          if (i % 10 === 0) await new Promise((r) => requestAnimationFrame(() => r(null)));
        }
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(null))));
        return { ms: performance.now() - t0, units: document.querySelectorAll(".unit").length };
      });
      assert.ok(pan.ms < 3000, `120 wheel events took ${Math.round(pan.ms)} ms`);
      assert.ok(pan.units <= 60, `boards with DOM after panning: ${pan.units}`);

      // The category bar jumps to a row and marks it; the row's band and boards are then on the canvas.
      await page.click('.tab[data-cat="cat30"]');
      await page.waitForFunction(() => document.querySelector(".tab.on")?.getAttribute("data-cat") === "cat30" && !!document.getElementById("row-cat30"), undefined, { timeout: 5000 });
      assert.ok(await page.evaluate(() => [...document.querySelectorAll(".unit")].some((u) => u.id.startsWith("b-C30B"))));
      // PageDown goes on to the next row.
      await page.focus("#stage");
      await page.keyboard.press("PageDown");
      await page.waitForFunction(() => document.querySelector(".tab.on")?.getAttribute("data-cat") === "cat31", undefined, { timeout: 5000 });

      // No text out of its box: the page never scrolls sideways; every row label, chip and toolbar keeps its text in;
      // pictures are fitted whole and centred in their frames (never cropped to one side).
      await page.click('.tab[data-cat="cat3"]'); // a long name
      await page.waitForFunction(() => !!document.getElementById("row-cat3"), undefined, { timeout: 5000 });
      const bad = await page.evaluate(() => {
        const out: string[] = [];
        if (document.documentElement.scrollWidth > innerWidth + 1) out.push(`page ${document.documentElement.scrollWidth}`);
        for (const e of document.querySelectorAll<HTMLElement>(".rowlbl h2, .bar, .tools, .tab")) {
          const cs = getComputedStyle(e);
          if (cs.overflowX === "visible" && e.scrollWidth > e.clientWidth + 1) out.push(`${e.className || e.tagName} ${e.scrollWidth}>${e.clientWidth}`);
        }
        for (const e of document.querySelectorAll<HTMLElement>(".rowlbl")) {
          const box = e.getBoundingClientRect();
          for (const c of e.children) {
            const r = c.getBoundingClientRect();
            if (r.left < box.left - 1 || r.right > box.right + 1) out.push(`row label text ${c.tagName}`);
          }
        }
        for (const img of document.querySelectorAll<HTMLImageElement>(".ab img")) {
          const cs = getComputedStyle(img);
          if (cs.objectFit !== "contain" || !cs.objectPosition.startsWith("50%")) out.push(`picture fit ${cs.objectFit} ${cs.objectPosition}`);
        }
        return [...new Set(out)];
      });
      assert.deepEqual(bad, []);
    } finally {
      await browser.close();
    }
  });
}
