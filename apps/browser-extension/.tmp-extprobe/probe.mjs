// Throwaway probe: does chrome.scripting.executeScript await an async func's promise? (run with node, delete after)
import { chromium } from "playwright";
import { fileURLToPath } from "node:url";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ext = fileURLToPath(new URL("./", import.meta.url));
const profile = await mkdtemp(join(tmpdir(), "extprobe-"));
const ctx = await chromium.launchPersistentContext(profile, {
  channel: process.env.PROBE_CHANNEL || "msedge",
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});
try {
  const page = await ctx.newPage();
  await page.route("**/probe.test/**", (r) => r.fulfill({ body: "<h1>hi</h1>", contentType: "text/html" }));
  await page.goto("https://probe.test/");
  const worker = ctx.serviceWorkers()[0] ?? (await ctx.waitForEvent("serviceworker", { timeout: 15_000 }));
  const out = await worker.evaluate(() => globalThis.probe());
  console.log(JSON.stringify(out));
} catch (e) {
  console.log("PROBE-ERROR: " + (e && e.message ? e.message : String(e)));
} finally {
  await ctx.close();
}
