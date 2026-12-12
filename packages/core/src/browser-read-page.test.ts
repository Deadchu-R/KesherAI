import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

// The browser extension's "Ask about this page" reader (apps/browser-extension/read-page.js), run in a real Chromium
// page. Skipped where Playwright's Chromium cannot start.
const READER = fileURLToPath(new URL("../../../apps/browser-extension/read-page.js", import.meta.url));

const ARTICLE = `<!doctype html><html><head><title>Cats and naps</title></head><body>
<header class="site-header"><nav><a href="/">Home</a> <a href="/news">News</a> <a href="/shop">Shop</a></nav></header>
<div class="cookie-banner">We use cookies. <button>OK</button></div>
<div class="layout">
  <div class="sidebar related"><ul><li><a href="/a">Ten dogs</a></li><li><a href="/b">Five birds</a></li><li><a href="/c">Fish facts</a></li></ul></div>
  <div class="post-content">
    <h1>Why cats nap</h1>
    <p>Cats sleep for twelve to sixteen hours a day, which is more than most mammals, and they do it in short naps.</p>
    <p>Their sleep is light, so they wake quickly when something moves, a habit kept from their days as hunters.</p>
    <h2>How to help</h2>
    <ul><li>A <strong>warm</strong> spot</li><li>A quiet corner, see <a href="/guide">the guide</a></li></ul>
    <pre><code>if (cat.tired) {
  nap();
}</code></pre>
    <p hidden>Secret hidden text</p>
    <table><tr><th>Age</th><th>Hours</th></tr><tr><td>Kitten</td><td>20</td></tr></table>
  </div>
</div>
<footer>© Cats Inc. <a href="/privacy">Privacy</a></footer>
<script>var tracking = "never read";</script>
</body></html>`;

async function read(html: string): Promise<{ title: string; url: string; text: string; selection: string; article: boolean } | undefined> {
  let chromium: typeof import("playwright").chromium;
  try {
    ({ chromium } = await import("playwright"));
  } catch {
    return undefined;
  }
  // Playwright's own Chromium when it was downloaded; otherwise the Chrome or Edge already on this
// machine (channel launches the installed browser and downloads nothing). Nothing at all → skip below.
const browser =
  (await chromium.launch().catch(() => undefined)) ??
  (await chromium.launch({ channel: "chrome" }).catch(() => undefined)) ??
  (await chromium.launch({ channel: "msedge" }).catch(() => undefined));
  if (!browser) return undefined;
  try {
    const page = await browser.newPage();
    await page.route("https://example.test/**", (r) => r.fulfill({ body: html, contentType: "text/html" }));
    await page.goto("https://example.test/post");
    await page.addScriptTag({ content: await readFile(READER, "utf8") });
    return await page.evaluate(() => (globalThis as unknown as { kesherReadPage(max?: number): never }).kesherReadPage(20000));
  } finally {
    await browser.close();
  }
}

test("read-page: the article comes back as Markdown, without menus, cookie bars, sidebars, footers or hidden text", async (t) => {
  const r = await read(ARTICLE);
  if (!r) return t.skip("Chromium is not available here");
  assert.equal(r.article, true);
  assert.equal(r.title, "Cats and naps");
  assert.match(r.text, /^# Why cats nap/);
  assert.match(r.text, /## How to help/);
  assert.match(r.text, /- A \*\*warm\*\* spot/);
  assert.match(r.text, /\[the guide\]\(https:\/\/example\.test\/guide\)/);
  assert.match(r.text, /```\nif \(cat\.tired\) \{\n {2}nap\(\);\n\}\n```/, "code keeps its indentation");
  assert.match(r.text, /\| Age \| Hours \|\n\| --- \| --- \|\n\| Kitten \| 20 \|/);
  for (const gone of ["Home", "cookies", "Ten dogs", "Privacy", "Secret hidden", "tracking"]) assert.doesNotMatch(r.text, new RegExp(gone));
});

test("read-page: a page with no clear article falls back to the whole page's text", async (t) => {
  const r = await read("<!doctype html><title>Tiny</title><body><a href='/x'>Login</a> <span>Short page</span></body>");
  if (!r) return t.skip("Chromium is not available here");
  assert.equal(r.article, false);
  assert.match(r.text, /Short page/);
});
