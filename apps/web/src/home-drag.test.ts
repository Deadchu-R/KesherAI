import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

// Edit screen's drag, in a real Chromium page with real pointer events: the Home's own blocks, dragged by the handle
// at once (no long press), with the mouse and with a finger. Skipped where Playwright's Chromium cannot start.
const SRC = fileURLToPath(new URL(".", import.meta.url));

const ENTRY = `
import "./styles.css";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { HomeLive } from "./HomeLive";
window.fetch = async () => new Response("{}", { status: 404 });
const head = document.body.appendChild(document.createElement("header"));
createRoot(document.body.appendChild(document.createElement("main"))).render(createElement(HomeLive, { head }));
`;

/** HomeLive and the app's styles as one script and one stylesheet. */
async function bundle(): Promise<{ js: string; css: string }> {
  const { build } = await import("esbuild");
  const out = await build({
    stdin: { contents: ENTRY, resolveDir: SRC, loader: "tsx" },
    bundle: true, write: false, outdir: "out", format: "iife", jsx: "automatic", conditions: ["source"], logLevel: "silent",
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" },
    loader: { ".woff": "empty", ".woff2": "empty", ".ttf": "empty", ".png": "empty", ".svg": "empty" },
  });
  const file = (end: string) => out.outputFiles.find((f) => f.path.endsWith(end))?.text ?? "";
  return { js: file(".js"), css: file(".css") };
}

for (const finger of [false, true]) {
  test(`edit screen: dragging a handle with ${finger ? "a finger" : "the mouse"} moves the block past several others`, async (t) => {
    const browser = await (await import("playwright")).chromium.launch().catch(() => undefined);
    if (!browser) return t.skip("no Chromium");
    try {
      const { js, css } = await bundle();
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: finger });
      await page.route("https://home.test/**", (r) => r.fulfill({ contentType: "text/html", body: `<!doctype html><meta charset="utf-8"><style>${css}</style>` }));
      await page.goto("https://home.test/");
      await page.addScriptTag({ content: js });
      await page.locator(".hm-edit-open").click();
      const rows = page.locator(".hm-edit:not(.lifted)");
      const order = () => rows.evaluateAll((all) => all.map((r) => (r as HTMLElement).dataset["editId"] ?? ""));
      const before = await order();
      assert.ok(before.length >= 3, `blocks: ${before.join()}`);
      const from = (await rows.first().locator(".hm-handle").boundingBox())!;
      const to = (await rows.last().boundingBox())!;
      const x = from.x + from.width / 2;
      const y = from.y + from.height / 2;
      const end = to.y + to.height / 2;
      const path = Array.from({ length: 12 }, (_, i) => y + ((end - y) * (i + 1)) / 12);
      if (finger) {
        const cdp = await page.context().newCDPSession(page);
        const touch = (type: "touchStart" | "touchMove" | "touchEnd", at?: number) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: at === undefined ? [] : [{ x, y: at }] });
        await touch("touchStart", y);
        for (const at of path) await touch("touchMove", at);
        await page.locator(".hm-edit.lifted").waitFor({ timeout: 2000 });
        await touch("touchEnd");
      } else {
        await page.mouse.move(x, y);
        await page.mouse.down();
        for (const at of path) await page.mouse.move(x, at);
        await page.locator(".hm-edit.lifted").waitFor({ timeout: 2000 });
        await page.mouse.up();
      }
      assert.deepEqual(await order(), [...before.slice(1), before[0]]);
      await page.locator(".hm-edit.lifted").waitFor({ state: "detached", timeout: 2000 });
    } finally {
      await browser.close();
    }
  });
}
