import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CdpRenderBrowser, FIND_JS, CdpRenderPage, fakeSocketScript, fixedTimeScript, globToRegExp, paneTabs, parseSelector, type PaneLink } from "./design-cdp.js";
import type { CdpTransport } from "./cdp.js";

// The pure and CDP-command parts of the design render in the app's own Chromium. Nothing here opens a window, a
// socket or the clock; paths come from join. The real pane tab is checked on the device.

/** A transport that records commands and answers by method; events can be pushed. */
function fake(answers: Record<string, (p: Record<string, unknown>) => unknown> = {}) {
  const sent: Array<{ method: string; params: Record<string, unknown> }> = [];
  const subs = new Set<(m: string, p: Record<string, unknown>) => void>();
  const t: CdpTransport = {
    async send(method, params = {}) {
      sent.push({ method, params });
      return answers[method]?.(params) ?? {};
    },
    onEvent(fn) { subs.add(fn); return () => subs.delete(fn); },
  };
  return { t, sent, emit: (m: string, p: Record<string, unknown> = {}) => subs.forEach((f) => f(m, p)) };
}

test("selectors: css with :has-text and :visible, text=, nth=, frames and comma lists", () => {
  assert.deepEqual(parseSelector(`.ws-tabs button:has-text("Saved")`), [[{ kind: "css", css: `.ws-tabs button:has-text("Saved")`, visible: false }]]);
  assert.deepEqual(parseSelector(`button[aria-label='x']:visible`), [[{ kind: "css", css: "button[aria-label='x']", visible: true }]]);
  assert.deepEqual(parseSelector(".tool-card >> nth=0"), [[{ kind: "css", css: ".tool-card", visible: false }, { kind: "nth", n: 0 }]]);
  assert.deepEqual(parseSelector(`text=כלים`)[0], [{ kind: "text", text: "כלים", exact: false }]);
  assert.equal(parseSelector("iframe.plugin-frame >> internal:control=enter-frame >> #a")[0]![1]!.kind, "frame");
  const list = parseSelector(`[role=tab]:has-text('Saved'), [role=tab]:has-text('שמורים')`);
  assert.equal(list.length, 2);
  assert.match((list[1]![0] as { css: string }).css, /שמורים/);
  assert.equal((parseSelector(`.task:has-text('t-221') .task-row`)[0]![0] as { css: string }).css, `.task:has-text('t-221') .task-row`);
  assert.throws(() => parseSelector("a:visible b"), /not supported/);
});

test("every selector in the shipped scenarios can be read", () => {
  const dir = join(import.meta.dirname, "../../../tools/design/scenarios");
  let n = 0;
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
    const text = readFileSync(join(dir, f), "utf8");
    for (const m of text.matchAll(/"(?:click|wait|fill|hover|scroll|top|select|shot)":\s*"((?:[^"\\]|\\.)*)"/g)) {
      assert.doesNotThrow(() => parseSelector(JSON.parse(`"${m[1]}"`) as string), `${f}: ${m[1]}`);
      n++;
    }
  }
  assert.ok(n > 100);
});

test("url globs: ** crosses slashes, * does not", () => {
  assert.ok(globToRegExp("**/api/config").test("http://127.0.0.1:7466/api/config"));
  assert.ok(globToRegExp("**/api/agents*").test("http://h/api/agents?x=1"));
  assert.ok(!globToRegExp("**/api/a*").test("http://h/api/a/b"));
  assert.ok(!globToRegExp("**/api/config").test("http://h/api/config2"));
});

test("page scripts are valid JavaScript with the board's data inside", () => {
  assert.doesNotThrow(() => new Function(fixedTimeScript(1700000000000)));
  assert.doesNotThrow(() => new Function(fakeSocketScript("/ws/x(\\?|$)", "", ["{\"a\":1}", { b64: "AQI=" }])));
  assert.doesNotThrow(() => new Function(`return ${FIND_JS}`));
  assert.match(fixedTimeScript(5), /const T = 5;/);
});

test("mocks: the last added answers first, fallback goes on, nothing left continues; fulfill and abort are CDP commands", async () => {
  const f = fake();
  const page = new CdpRenderPage(f.t);
  await page.route("**/api/x", async (r) => { await r.fulfill({ json: { a: 1 }, status: 201 }); });
  await page.route("**/api/x", async (r) => (r.request().method() === "POST" ? r.fulfill({ body: "no" }) : r.fallback()));
  assert.equal(f.sent.filter((c) => c.method === "Fetch.enable").length, 1);
  const paused = (requestId: string, method: string) => f.emit("Fetch.requestPaused", { requestId, request: { url: "http://h/api/x", method } });
  paused("1", "GET");
  paused("2", "POST");
  f.emit("Fetch.requestPaused", { requestId: "3", request: { url: "http://h/other", method: "GET" } });
  await new Promise((r) => setImmediate(r));
  const by = (id: string) => f.sent.filter((c) => c.params.requestId === id).map((c) => c.method);
  assert.deepEqual(by("1"), ["Fetch.fulfillRequest"]);
  const one = f.sent.find((c) => c.params.requestId === "1")!;
  assert.equal(one.params.responseCode, 201);
  assert.equal(Buffer.from(one.params.body as string, "base64").toString(), '{"a":1}');
  assert.deepEqual(by("2"), ["Fetch.fulfillRequest"]);
  assert.deepEqual(by("3"), ["Fetch.continueRequest"]);
});

test("a browser context sets size, touch, language and the frozen clock; a picture is PNG or WebP of the still page", async () => {
  const f = fake({ "Page.captureScreenshot": () => ({ data: Buffer.from("img").toString("base64") }), "Page.getLayoutMetrics": () => ({ cssContentSize: { width: 390, height: 2000 } }) });
  let closed = 0;
  const b = new CdpRenderBrowser({ open: async () => ({ transport: f.t, close: async () => void closed++ }) });
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, locale: "he-IL", deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(1000);
  const m = f.sent.find((c) => c.method === "Emulation.setDeviceMetricsOverride")!;
  assert.deepEqual(m.params, { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  assert.ok(f.sent.some((c) => c.method === "Emulation.setTouchEmulationEnabled"));
  assert.ok(f.sent.some((c) => c.method === "Emulation.setLocaleOverride" && c.params.locale === "he-IL"));
  assert.ok(f.sent.some((c) => c.method === "Page.addScriptToEvaluateOnNewDocument" && String(c.params.source).includes("const T = 1000;")));
  assert.equal((await page.screenshot({ type: "webp", fullPage: true })).toString(), "img");
  const shot = f.sent.filter((c) => c.method === "Page.captureScreenshot").at(-1)!;
  assert.equal(shot.params.format, "webp");
  assert.deepEqual(shot.params.clip, { x: 0, y: 0, width: 390, height: 2000, scale: 1 });
  await page.screenshot({});
  assert.equal(f.sent.filter((c) => c.method === "Page.captureScreenshot").at(-1)!.params.format, "png");
  await ctx.close();
  assert.equal(closed, 1);
  assert.equal(b.webp, true);
});

test("pane tabs: none without a pane; opens a private tab, waits for its debugger, closes it", async () => {
  const calls: string[] = [];
  const f = fake();
  let ready = false;
  const link: PaneLink = {
    hasPane: () => true,
    paneCall: (async (a: string, args?: Record<string, unknown>) => { calls.push(`${a}:${JSON.stringify(args)}`); setTimeout(() => (ready = true), 5); return 7; }) as PaneLink["paneCall"],
    paneCdp: () => (ready ? { transport: f.t, painted: (fn) => fn() } : undefined),
  };
  assert.equal(paneTabs({ ...link, hasPane: () => false }), undefined);
  const tab = await paneTabs(link, 1000)!.open();
  await tab.close();
  assert.deepEqual(calls, ['pane-new:{"private":true}', 'pane-close:{"id":7}']);
  await assert.rejects(paneTabs({ ...link, paneCdp: () => undefined }, 30)!.open(), /did not start/);
});
