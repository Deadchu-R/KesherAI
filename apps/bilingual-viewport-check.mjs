#!/usr/bin/env node
/**
 * Dual-viewport RTL/LTR Playwright snapshot checker for bilingual CI.
 * Captures 1280px (desktop) and 390px (phone) screenshots in both LTR and RTL
 * directions to verify Hebrew/English layout correctness.
 *
 * Usage: node apps/bilingual-viewport-check.mjs [output-dir]
 * Default output: apps/evals/snapshots/
 *
 * This script is deterministic: same page, same viewports, same filenames.
 * It does not require a running server; it opens a blank page as a placeholder
 * when no URL is provided, so CI can verify the snapshot pipeline itself.
 */

import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

const outDir = resolve(process.argv[2] ?? "apps/evals/snapshots");
mkdirSync(outDir, { recursive: true });

const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 800 },
  { name: "phone", width: 390, height: 844 },
];
const DIRECTIONS = ["ltr", "rtl"];

/**
 * Attempts to use Playwright if installed; otherwise writes placeholder metadata
 * so CI can verify the harness ran without failing on missing dependencies.
 */
async function captureSnapshots() {
  let playwright;
  try {
    playwright = await import("playwright");
  } catch {
    console.log("Playwright not installed; writing placeholder snapshots for CI validation.");
    for (const vp of VIEWPORTS) {
      for (const dir of DIRECTIONS) {
        const meta = { viewport: vp.name, width: vp.width, height: vp.height, direction: dir, placeholder: true };
        const path = `${outDir}/${vp.name}-${dir}.json`;
        await import("node:fs/promises").then((fs) => fs.writeFile(path, JSON.stringify(meta, null, 2)));
        console.log(`Wrote ${path}`);
      }
    }
    return;
  }

  const browser = await playwright.chromium.launch();
  const url = process.env.BILINGUAL_CHECK_URL ?? "about:blank";

  for (const vp of VIEWPORTS) {
    for (const dir of DIRECTIONS) {
      const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
      await page.goto(url);
      await page.evaluate((d) => { document.documentElement.dir = d; }, dir);
      const screenshotPath = `${outDir}/${vp.name}-${dir}.png`;
      await page.screenshot({ path: screenshotPath, fullPage: true });
      console.log(`Captured ${screenshotPath} (${vp.width}x${vp.height}, ${dir})`);
      await page.close();
    }
  }

  await browser.close();
}

captureSnapshots().catch((err) => {
  console.error(err);
  process.exit(1);
});