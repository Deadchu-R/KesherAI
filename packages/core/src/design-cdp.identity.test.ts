import { test } from "node:test";
import assert from "node:assert/strict";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { CdpRenderBrowser, FIND_JS, fakeSocketScript, fixedTimeScript, globToRegExp, paneTabs, parseSelector, type PaneLink } from "./design-cdp.js";
import type { CdpTransport } from "./cdp.js";
import type { PwPage, PwRoute } from "./design-render.js";

// The cases tests/design_cdp.rs replays in Rust. Made-up data only; the tab, the network and the pane are fakes.

type Json = Record<string, unknown>;
const attempt = async (fn: () => unknown): Promise<unknown> => {
  try { return { ok: (await fn()) ?? null }; } catch (e) { return { error: (e as Error).message }; }
};
const settle = () => new Promise((r) => setTimeout(r, 5));

const selectors = [
  `.ws-tabs button:has-text("Saved")`, `button[aria-label='x']:visible`, ".tool-card >> nth=0", ".a >> nth=-1", "nth=-0", "nth=007",
  "nth=", "nth=1.5", "nth=١", "text=כלים", `text="שלום >> עולם"`, `text='a, b'`, `text=  "x"  `, `text="`, `text="a'`, "text=",
  "iframe.plugin-frame >> internal:control=enter-frame >> #a", `[role=tab]:has-text('Saved'), [role=tab]:has-text('שמורים')`,
  `.task:has-text('t-221') .task-row`, "a:visible b", "a:visible:visible", ":visible", "", "   ", ",", "a,,b", "a(b,c), d[e,f]",
  "a)b,c", "a >>b", "a>> b", "a >> >> b", "a  >>  b", "a\u00a0>>\u00a0b", "a\u0085>> b", "\ufeffdiv\u3000", "a >> ", " >> a",
];

const globs: Array<[string, string[]]> = [
  ["**/api/config", ["http://127.0.0.1:7466/api/config", "http://h/api/config2", "/api/config", "api/config", ""]],
  ["**/api/agents*", ["http://h/api/agents?x=1", "http://h/api/agents/1"]],
  ["**/api/a*", ["http://h/api/a/b", "http://h/api/abc"]],
  ["**", ["", "a/b/c", "a\nb"]], ["*", ["", "abc", "a/b", "a\nb"]], ["a?c", ["abc", "a/c", "a\rc", "a\u2028c", "ac", "a😀c"]],
  ["a??c", ["a😀c"]], ["***", ["x/y"]], ["**x", ["x", "a/x", "a/y"]], ["**/", ["/", "a/", "a"]],
  ["a.+^${}()|[]\\b", ["a.+^${}()|[]\\b", "aXb"]], ["http://h/{a,b}-#&~", ["http://h/{a,b}-#&~", "http://h/a-#&~"]],
  ["**/שלום/*", ["http://h/שלום/עולם", "http://h/שלום/a/b"]], ["", ["", "a"]], ["{B}{S}", ["{B}{S}"]],
];

const socket: Array<[string, string, Array<string | { b64: string }>]> = [
  ["\\/ws\\/x(\\?|$)", "", ['{"a":1}', { b64: "AQI=" }]], ["", "i", []], ["שלום\"\n", "gu", ["עולם", "</script>\u2028\u0001"]],
];

const times = [1700000000000, 5, 0, -0, -1.5, 1e21, 1e-7, NaN, Infinity, -Infinity];

/** One run of a page: a context from `context`, then the steps; `answers` are the tab's, by method, the last repeated. */
interface Run { context: Json; answers?: Record<string, Json[]>; steps: unknown[][]; loads?: boolean }

async function run(c: Run): Promise<Json> {
  const log: unknown[] = [];
  const queues = new Map(Object.entries(c.answers ?? {}).map(([k, v]) => [k, [...v]]));
  const subs = new Set<(m: string, p: Json) => void>();
  const emit = (m: string, p: Json) => subs.forEach((f) => f(m, p));
  const transport: CdpTransport = {
    async send(method, params = {}) {
      log.push([method, params]);
      const q = queues.get(method);
      const a = (q && q.length > 1 ? q.shift() : q?.[0]) ?? {};
      if (method === "Page.navigate" && c.loads) emit("Page.loadEventFired", {});
      if ("fail" in a) throw new Error(String(a.fail));
      return a;
    },
    onEvent(fn) { subs.add(fn); return () => subs.delete(fn); },
  };
  let closed = 0;
  const context = await new CdpRenderBrowser({ open: async () => ({ transport, close: async () => { closed++; throw new Error("gone"); } }) }).newContext(c.context);
  const results: unknown[] = [];
  let page: PwPage | undefined;
  results.push(await attempt(async () => void (page = await context.newPage())));
  const p = page as PwPage & { evaluate(e: string): Promise<unknown> };
  const handler = (spec: Json) => async (r: PwRoute): Promise<void> => {
    const act = spec.act as string;
    if (act === "fulfill") return r.fulfill(spec.o as Json);
    if (act === "fallback") return r.fallback();
    if (act === "abort") return r.abort(spec.code as string | undefined);
    if (act === "fetch") return r.fulfill({ json: await (await r.fetch()).json() });
    if (act === "post") return r.request().method() === "POST" ? r.fulfill({ body: "posted" }) : r.fallback();
    if (act === "throw") throw new Error("no");
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: { method: string }) => {
    log.push(["web", { url, method: init.method }]);
    return new Response('{"b":1.50,"a":["ש"],"2":1e3,"b":2}');
  }) as unknown as typeof fetch;
  try {
    for (const [op, a, b, x] of c.steps as Array<[string, never, never, never]>) {
      results.push(await attempt(async () => {
        if (op === "route") return p.route(a, handler(b));
        if (op === "paused") { emit("Fetch.requestPaused", { requestId: a, request: { url: b, method: x ?? "GET" } }); return settle(); }
        if (op === "socket") return p.routeWebSocket!(new RegExp(a, b), (ws) => { for (const m of x as Array<string | number[]>) ws.send(typeof m === "string" ? m : Buffer.from(m)); });
        if (op === "initScript") return p.addInitScript(a);
        if (op === "initFunction") return p.addInitScript(new Function(`return ${a}`)() as never, b);
        if (op === "clock") return p.clock.setFixedTime(a);
        if (op === "evaluate") return p.evaluate(a);
        if (op === "goto") return p.goto(a, { timeout: b ?? undefined });
        if (op === "wait") return p.waitForTimeout(a);
        if (op === "screenshot") return (await p.screenshot(a)).toString("base64");
        // ["locator", selector, action, options, value]
        const l = p.locator(a).first();
        const action = b as string, o = (x ?? {}) as { timeout?: number; force?: boolean };
        const value = (c.steps.find((s) => s[1] === a && s[2] === b && s[3] === x) as unknown[])[4] as string;
        if (action === "waitFor") return l.waitFor(o);
        if (action === "click") return l.click(o);
        if (action === "hover") return l.hover(o);
        if (action === "fill") return l.fill(value, o);
        if (action === "select") return l.selectOption!(value, o);
        if (action === "scroll") return l.scrollIntoViewIfNeeded!(o);
        if (action === "evaluate") return l.evaluate!(new Function(`return ${value}`)() as never);
        return (await l.screenshot!(o as Json)).toString("base64");
      }));
    }
  } finally {
    globalThis.fetch = realFetch;
  }
  await context.close();
  return { results, log, closed };
}

const rect = (w: number, h: number) => ({ result: { value: { x: 10.5, y: 20, w, h } } });
const paused = (id: string, url = "http://h/api/x", method = "GET") => ["paused", id, url, method];

const runs: Run[] = [
  { context: { viewport: { width: 390, height: 844 }, locale: "he-IL", deviceScaleFactor: 2, isMobile: true, hasTouch: true }, answers: { "Page.captureScreenshot": [{ data: "aW1n" }], "Page.getLayoutMetrics": [{ cssContentSize: { width: 390, height: 2000 } }] },
    steps: [["clock", 1000], ["screenshot", { type: "webp", fullPage: true }], ["screenshot", {}], ["screenshot", { type: "jpeg" }]] },
  { context: {}, answers: { "Emulation.setLocaleOverride": [{ fail: "already" }], "Page.getLayoutMetrics": [{ contentSize: { width: 1, height: 2 } }, { cssContentSize: null }], "Page.captureScreenshot": [{ data: "" }] },
    steps: [["screenshot", { fullPage: 1 }], ["screenshot", { fullPage: true }], ["initScript", "x()"], ["initFunction", "(a) => a.locale", { locale: "עב", phone: false }], ["initFunction", "() => 1"], ["wait", 1]] },
  { context: { viewport: { width: null }, locale: 5, deviceScaleFactor: "3", isMobile: 1, hasTouch: "yes" }, steps: [] },
  { context: {}, answers: { "Page.enable": [{ fail: "closed" }] }, steps: [] },
  { context: {}, steps: [
    ["route", "**/api/x", { act: "fulfill", o: { json: { a: 1, t: "שלום" }, status: 201, body: "ignored" } }], ["route", "**/api/x", { act: "post" }],
    paused("1"), paused("2", "http://h/api/x", "POST"), paused("3", "http://h/other"),
    ["route", "**/api/body", { act: "fulfill", o: { body: "שלום", contentType: "text/html", status: "404" } }], paused("4", "http://h/api/body"),
    ["route", "**/api/empty", { act: "fulfill", o: { json: null } }], paused("5", "http://h/api/empty"),
    ["route", "**/api/bare", { act: "fulfill", o: { contentType: null, status: null } }], paused("6", "http://h/api/bare"),
    ["route", "**/a/*", { act: "abort" }], paused("7", "http://h/a/1"),
    ["route", "**/a/off", { act: "abort", code: "InternetDisconnected" }], paused("8", "http://h/a/off"),
    ["route", "**/a/refused", { act: "abort", code: "connectionrefused" }], paused("9", "http://h/a/refused"),
    ["route", "**/a/odd", { act: "abort", code: "timedout" }], paused("10", "http://h/a/odd"),
    ["route", "**/real", { act: "fetch" }], paused("11", "http://h/real"),
    ["route", "**/bad", { act: "throw" }], paused("12", "http://h/bad"),
  ] },
  { context: {}, answers: { "Fetch.fulfillRequest": [{ fail: "answered" }], "Fetch.continueRequest": [{ fail: "answered" }] }, steps: [["route", "**", { act: "fulfill", o: {} }], paused("1"), ["route", "**", { act: "fallback" }], paused("2")] },
  { context: {}, answers: { "Runtime.evaluate": [{ result: { value: 3 } }, { result: {} }, {}, { exceptionDetails: { text: "t", exception: { description: "Error: נפל" } } }, { exceptionDetails: { text: "Uncaught", exception: {} } }, { exceptionDetails: {} }, { fail: "closed" }] },
    steps: [["evaluate", "1+2"], ["evaluate", "a"], ["evaluate", "b"], ["evaluate", "c"], ["evaluate", "d"], ["evaluate", "e"], ["evaluate", "f"]] },
  { context: {}, steps: [["socket", "\\/ws\\/x(\\?|$)", "", ['{"a":1}', [1, 2], "שלום", []]], ["socket", "a\\/b", "i", []]] },
  { context: {}, loads: true, steps: [["goto", "http://h/שלום"]] },
  { context: {}, steps: [["goto", "http://h/", 1]] },
  { context: {}, answers: { "Page.navigate": [{ errorText: "net::ERR_FAILED" }] }, steps: [["goto", "http://h/"]] },
  { context: {}, answers: { "Runtime.evaluate": [{ result: { value: null } }, rect(5, 5)] }, steps: [["locator", "#a", "waitFor"], ["locator", "#a", "click"], ["locator", "text=שמור", "hover"]] },
  { context: {}, answers: { "Runtime.evaluate": [rect(0, 5)] }, steps: [["locator", "#a", "click", { force: true }], ["locator", "#a", "click", { timeout: -1 }], ["locator", "#a", "hover", { timeout: -1.5 }], ["locator", "#a", "scroll"]] },
  { context: {}, answers: { "Runtime.evaluate": [rect(3, 3)] }, steps: [["locator", "input >> nth=1", "fill", {}, 'שלום "x"\n'], ["locator", "select", "select", null, "b"], ["locator", "#a", "evaluate", null, "(el) => el.click()"], ["locator", "a:visible b", "click"]] },
  { context: {}, answers: { "Runtime.evaluate": [{ result: { value: { x: 1, y: 2, width: 3, height: 4 } } }, {}], "Page.captureScreenshot": [{ data: "aW1n" }] }, steps: [["locator", ".card", "shot", { type: "webp" }]] },
  { context: {}, answers: { "Runtime.evaluate": [{ result: { value: null } }] }, steps: [["locator", ".card", "shot"], ["locator", "#a", "waitFor", { timeout: -1 }]] },
];

/** The pane: its debugger attaches at the `ready`th look (0: never). */
async function pane(hasPane: boolean, ready: number, wait: number, closeFails: boolean): Promise<Json> {
  const log: unknown[] = [];
  let looks = 0;
  const transport: CdpTransport = { send: async () => ({}), onEvent: () => () => undefined };
  const link: PaneLink = {
    hasPane: () => hasPane,
    paneCall: (async (action: string, args?: Json) => { log.push([action, args]); if (action === "pane-close" && closeFails) throw new Error("no tab"); return 7; }) as PaneLink["paneCall"],
    paneCdp: () => (++looks === ready ? { transport, painted: (fn) => fn() } : undefined),
  };
  const tabs = paneTabs(link, wait);
  if (!tabs) return { tabs: false, log };
  const opened = await attempt(async () => { const tab = await tabs.open(); await tab.close(); });
  return { tabs: true, opened, log };
}

async function cases(): Promise<Json[]> {
  const out: Json[] = [];
  for (const s of selectors) out.push({ fn: "parseSelector", in: s, out: await attempt(() => parseSelector(s)) });
  for (const [glob, urls] of globs) {
    const re = globToRegExp(glob);
    // `.source` writes `/` as `\/`; the Rust port keeps the text the expression was made from.
    out.push({ fn: "glob", in: glob, source: re.source.replaceAll("\\/", "/"), urls, out: urls.map((u) => re.test(u)) });
  }
  out.push({ fn: "findJs", out: FIND_JS });
  for (const [source, flags, messages] of socket) out.push({ fn: "fakeSocket", source, flags, messages, out: fakeSocketScript(source, flags, messages) });
  for (const ms of times) out.push({ fn: "fixedTime", ms: String(ms), out: fixedTimeScript(ms) });
  for (const r of runs) out.push({ fn: "run", ...r, out: await run(r) });
  for (const [hasPane, ready, wait, closeFails] of [[false, 1, 1000, false], [true, 1, 1000, false], [true, 3, 1000, false], [true, 0, -1, false], [true, 0, -1, true], [true, 1, 1000, true]] as const) {
    out.push({ fn: "pane", hasPane, ready, wait, closeFails, out: await pane(hasPane, ready, wait, closeFails) });
  }
  return out;
}

test("design-cdp: the cases the Rust port replays", async () => {
  const now = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("design_cdp", now);
  assert.deepEqual(readGolden("design_cdp").map((c) => JSON.stringify(c)), now.map((c) => JSON.stringify(c)));
});
