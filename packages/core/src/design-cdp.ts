/**
 * Renders the design-doc boards with the app's OWN Chromium (the browser pane's tabs), over CDP, so an installed
 * KesherAI needs neither Playwright nor a source folder. `CdpRenderPage` answers the small part of Playwright's page API
 * that design-render.ts uses (mocked requests, a frozen clock, selectors with `:has-text`, `text=`, `nth=` and frames,
 * clicks, a still screenshot as PNG or WebP). Playwright stays the developer's fallback (tools/design/render.ts).
 *
 * Everything here talks CDP only (`CdpTransport`), so it is tested with a fake transport. The part that needs a real
 * window (the pane's tab and its painting) is checked on the device.
 */
import type { CdpTransport } from "./cdp.js";
import type { PwBrowser, PwLocator, PwPage, PwRoute } from "./design-render.js";

/** One step of a Playwright selector (`a >> nth=1 >> b`), as the page-side finder reads it. */
export type SelectorPart =
  | { kind: "css"; css: string; visible: boolean }
  | { kind: "text"; text: string; exact: boolean }
  | { kind: "nth"; n: number }
  | { kind: "frame" };

/** Splits `s` at top-level commas (not inside quotes, brackets or parentheses). */
function topLevel(s: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = "";
  let cur = "";
  for (const c of s) {
    if (quote) { if (c === quote) quote = ""; }
    else if (c === '"' || c === "'") quote = c;
    else if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === sep && depth === 0) { out.push(cur); cur = ""; continue; }
    cur += c;
  }
  out.push(cur);
  return out;
}

/** The quoted or bare argument of `text=...`. */
function unquote(v: string): { text: string; exact: boolean } {
  const t = v.trim();
  const m = /^(["'])([\s\S]*)\1$/.exec(t);
  return m ? { text: m[2]!, exact: true } : { text: t, exact: false };
}

/**
 * Reads a Playwright selector the way design scenarios write it: parts joined by `>>` (css, `text=`, `nth=N`,
 * `internal:control=enter-frame`), css with trailing `:has-text("..")` and `:visible`, and comma lists of those.
 *
 * @param selector - The scenario's selector.
 * @returns The alternatives (a comma list), each a chain of parts.
 * @throws For a selector this reader does not know (`:has-text` in the middle of a compound), so a board names it.
 */
export function parseSelector(selector: string): SelectorPart[][] {
  return topLevel(selector, ",").map((alt) =>
    alt.split(/\s>>\s/).map((raw): SelectorPart => {
      const p = raw.trim();
      if (p === "internal:control=enter-frame") return { kind: "frame" };
      const nth = /^nth=(-?\d+)$/.exec(p);
      if (nth) return { kind: "nth", n: Number(nth[1]) };
      if (p.startsWith("text=")) return { kind: "text", ...unquote(p.slice(5)) };
      // `:visible` is a filter on the result; `:has-text("..")` (anywhere in the compound chain) is turned into marks by the finder.
      const visible = p.endsWith(":visible");
      const css = visible ? p.slice(0, -8) : p;
      if (/:visible/.test(css)) throw new Error(`Selector not supported by the app's own renderer: ${selector}`);
      return { kind: "css", css: css || "*", visible };
    }),
  );
}

/**
 * Page-side finder: `(alternatives) => Element | null`. Runs inside the page (a string, so it has no host imports).
 * Alternatives are merged in document order; `>> nth=` picks from the list so far; a frame step enters each iframe.
 */
export const FIND_JS = `(alts) => {
  const norm = (s) => String(s).replace(/\\s+/g, " ").trim().toLowerCase();
  const shown = (e) => { const r = e.getBoundingClientRect(); const st = e.ownerDocument.defaultView.getComputedStyle(e); return r.width > 0 && r.height > 0 && st.visibility !== "hidden"; };
  const run = (parts) => {
    let roots = [document];
    for (const p of parts) {
      if (p.kind === "frame") roots = roots.map((e) => e.contentDocument).filter(Boolean);
      else if (p.kind === "nth") { const i = p.n < 0 ? roots.length + p.n : p.n; roots = roots[i] ? [roots[i]] : []; }
      else {
        const found = [];
        for (const r of roots) {
          if (p.kind === "css") {
            // :has-text("x") -> a mark on the elements before it that contain x (case-insensitive), then a plain query.
            let css = p.css; const marked = []; let n = 0;
            for (let m; (m = /:has-text\\(("[^"]*"|'[^']*')\\)/.exec(css)); n++) {
              const text = m[1].slice(1, -1); const attr = "data-kq" + n;
              for (const e of r.querySelectorAll(css.slice(0, m.index) || "*")) if (norm(e.textContent).includes(norm(text))) { e.setAttribute(attr, ""); marked.push([e, attr]); }
              css = css.slice(0, m.index) + "[" + attr + "]" + css.slice(m.index + m[0].length);
            }
            try { for (const e of r.querySelectorAll(css)) if (!p.visible || shown(e)) found.push(e); }
            finally { for (const [e, attr] of marked) e.removeAttribute(attr); }
          } else {
            const want = norm(p.text);
            const hit = (e) => (p.exact ? norm(e.textContent) === want : norm(e.textContent).includes(want));
            for (const e of r.querySelectorAll("*")) if (hit(e) && ![...e.children].some(hit)) found.push(e);
          }
        }
        roots = [...new Set(found)];
      }
    }
    return roots;
  };
  const all = [...new Set(alts.flatMap(run))].filter((e) => e.nodeType === 1);
  all.sort((a, b) => (a === b ? 0 : a.compareDocumentPosition(b) & 4 ? -1 : 1));
  return all[0] || null;
}`;

/** A page-side expression that finds the selector's element and runs `body` (using `el`), or gives null when none. */
function probe(selector: string, body: string): string {
  return `(() => { const el = (${FIND_JS})(${JSON.stringify(parseSelector(selector))}); if (!el) return null; ${body} })()`;
}

/** Page-side: the element's centre in the top page's pixels (frames' offsets added), after scrolling it into view. */
const CENTRE = `el.scrollIntoView({ block: "nearest", inline: "nearest" });
  const r = el.getBoundingClientRect(); let x = r.left + r.width / 2, y = r.top + r.height / 2;
  for (let w = el.ownerDocument.defaultView; w && w.frameElement; w = w.parent) { const f = w.frameElement.getBoundingClientRect(); x += f.left; y += f.top; }
  return { x, y, w: r.width, h: r.height };`;

/**
 * Turns a Playwright URL glob into a regular expression (`**` crosses slashes, `*` does not, `?` is one character).
 *
 * @param glob - The mock's URL pattern.
 * @returns The expression that matches the whole URL.
 */
export function globToRegExp(glob: string): RegExp {
  let s = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") { s += ".*"; i++; if (glob[i + 1] === "/") { s += "(?:"; s = s.slice(0, -3) + ".*"; } }
      else s += "[^/]*";
    } else if (c === "?") s += ".";
    else s += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${s}$`);
}

/** Page-side: replaces matching WebSocket connections with a fake that opens and sends the board's messages. */
export function fakeSocketScript(source: string, flags: string, messages: Array<string | { b64: string }>): string {
  return `(() => {
  const Real = window.WebSocket; const re = new RegExp(${JSON.stringify(source)}, ${JSON.stringify(flags)}); const msgs = ${JSON.stringify(messages)};
  class Fake extends EventTarget {
    constructor(url) { super(); this.url = String(url); this.readyState = 0; this.binaryType = "blob"; this.protocol = ""; this.extensions = ""; this.bufferedAmount = 0;
      setTimeout(() => { this.readyState = 1; this._e(new Event("open")); for (const m of msgs) { let d = m; if (typeof m !== "string") { const b = Uint8Array.from(atob(m.b64), (c) => c.charCodeAt(0)); d = this.binaryType === "blob" ? new Blob([b]) : b.buffer; } this._e(new MessageEvent("message", { data: d })); } }, 0); }
    _e(ev) { const h = this["on" + ev.type]; if (typeof h === "function") h.call(this, ev); this.dispatchEvent(ev); }
    send() {} close() { this.readyState = 3; this._e(new Event("close")); }
  }
  window.WebSocket = new Proxy(Real, { construct(t, a, nt) { return re.test(String(a[0])) ? new Fake(a[0]) : Reflect.construct(t, a, nt); } });
})()`;
}

/** Page-side: a frozen clock (Playwright's `clock.setFixedTime`): `new Date()` and `Date.now()` give `ms`. */
export function fixedTimeScript(ms: number): string {
  return `(() => { const T = ${Number(ms)}; const R = Date; class D extends R { constructor(...a) { if (a.length) super(...a); else super(T); } static now() { return T; } } window.Date = D; })()`;
}

const STILL_STYLE = `*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; scroll-behavior: auto !important; }`;

/** A pane tab the renderer may use: its CDP connection, how to paint it, and how to close it. */
export interface CdpTab {
  transport: CdpTransport;
  painted?: <T>(fn: () => Promise<T>) => Promise<T>;
  close(): Promise<void>;
}
/** Where the renderer gets tabs from (the browser pane in the app; a fake in tests). */
export interface CdpTabs {
  open(): Promise<CdpTab>;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** How a page answers a request for the file's mocks (the route handler's view of one paused request). */
class CdpRoute implements PwRoute {
  constructor(private t: CdpTransport, private id: string, private req: { url: string; method: string }, private next: () => Promise<void>) {}
  request() { return { method: () => this.req.method }; }
  async fulfill(o: Record<string, unknown>): Promise<void> {
    const json = o.json !== undefined;
    const raw = json ? Buffer.from(JSON.stringify(o.json)) : Buffer.from((o.body as string | Buffer | undefined) ?? "");
    const type = json ? "application/json" : String(o.contentType ?? "text/plain");
    await this.t.send("Fetch.fulfillRequest", {
      requestId: this.id,
      responseCode: Number(o.status ?? 200),
      responseHeaders: [{ name: "content-type", value: type }, { name: "access-control-allow-origin", value: "*" }],
      body: raw.toString("base64"),
    });
  }
  fallback(): Promise<void> { return this.next(); }
  async abort(code = "failed"): Promise<void> {
    const map: Record<string, string> = { internetdisconnected: "InternetDisconnected", failed: "Failed", connectionrefused: "ConnectionRefused" };
    await this.t.send("Fetch.failRequest", { requestId: this.id, errorReason: map[code.toLowerCase()] ?? "Failed" });
  }
  /** The real answer, asked for from here (the render's own local server), so a mock can change a part of it. */
  async fetch(): Promise<{ json(): Promise<unknown> }> {
    const res = await fetch(this.req.url, { method: this.req.method });
    return { json: () => res.json() as Promise<unknown> };
  }
}

/** One element of the page, found by a scenario selector (the first match, looked up again for each action). */
class CdpLocator implements PwLocator {
  constructor(private page: CdpRenderPage, private sel: string) {}
  /** Waits until the element exists (and shows); the same default as Playwright's actions. */
  private async need(timeout = 30_000, visible = true): Promise<{ x: number; y: number; w: number; h: number }> {
    const until = Date.now() + timeout;
    for (;;) {
      const r = (await this.page.evaluate(probe(this.sel, CENTRE))) as { x: number; y: number; w: number; h: number } | null;
      if (r && (!visible || (r.w > 0 && r.h > 0))) return r;
      if (Date.now() > until) throw new Error(`Timeout ${timeout} ms waiting for ${this.sel}`);
      await sleep(100);
    }
  }
  async waitFor(o: { timeout?: number } = {}): Promise<void> { await this.need(o.timeout); }
  async click(o: { timeout?: number; force?: boolean } = {}): Promise<void> {
    const r = await this.need(o.timeout, !o.force);
    await this.page.mouse(r.x, r.y, true);
  }
  async hover(o: { timeout?: number } = {}): Promise<void> {
    const r = await this.need(o.timeout);
    await this.page.mouse(r.x, r.y, false);
  }
  async fill(v: string, o: { timeout?: number } = {}): Promise<void> {
    await this.need(o.timeout);
    // The native setter and an input event, so frameworks that track the value see it.
    await this.page.evaluate(probe(this.sel, `el.focus(); const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      const set = Object.getOwnPropertyDescriptor(proto, "value")?.set; if (set) set.call(el, ${JSON.stringify(v)}); else el.value = ${JSON.stringify(v)};
      el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); return true;`));
  }
  /** Chooses the option with this value (a <select> takes it the same way as fill). */
  async selectOption(v: string, o: { timeout?: number } = {}): Promise<unknown> { return this.fill(v, o); }
  async scrollIntoViewIfNeeded(o: { timeout?: number } = {}): Promise<void> { await this.need(o.timeout, false); }
  async evaluate(fn: (el: Element) => void): Promise<void> {
    // A compiled arrow may call esbuild's `__name`: given an empty one so it still runs in the page.
    await this.page.evaluate(probe(this.sel, `const __name = (f) => f; (${fn.toString()})(el); return true;`));
  }
  async screenshot(o: Record<string, unknown>): Promise<Buffer> {
    const r = (await this.page.evaluate(probe(this.sel, `el.scrollIntoView({ block: "nearest" }); const r = el.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height };`))) as { x: number; y: number; width: number; height: number } | null;
    if (!r) throw new Error(`No element for ${this.sel}`);
    return this.page.capture(o, { ...r, scale: 1 });
  }
}

/** The page of {@link CdpRenderBrowser}: the part of Playwright's page API design-render.ts uses, over CDP. */
export class CdpRenderPage implements PwPage {
  private routes: Array<{ re: RegExp; handler: (r: PwRoute) => Promise<void> }> = [];
  private fetching = false;
  private off: () => void;
  private waiters = new Set<(method: string) => void>();
  readonly clock = { setFixedTime: (t: number) => this.addInitScript(fixedTimeScript(t)) };

  /**
   * @param t - The tab's CDP connection.
   * @param painted - Runs a capture while the tab is painted (a hidden pane tab is moved where it paints).
   */
  constructor(private t: CdpTransport, private painted: <T>(fn: () => Promise<T>) => Promise<T> = (fn) => fn()) {
    this.off = t.onEvent((m, p) => {
      for (const w of this.waiters) w(m);
      if (m === "Fetch.requestPaused") void this.paused(p);
    });
  }

  /** Sets the size, touch and language of the context, as Playwright's `newContext` does. */
  async setup(o: { width: number; height: number; scale: number; mobile: boolean; touch: boolean; locale: string }): Promise<void> {
    await this.t.send("Page.enable");
    await this.t.send("Runtime.enable");
    await this.t.send("Emulation.setDeviceMetricsOverride", { width: o.width, height: o.height, deviceScaleFactor: o.scale, mobile: o.mobile });
    if (o.touch) await this.t.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await this.t.send("Emulation.setLocaleOverride", { locale: o.locale }).catch(() => undefined);
    await this.addInitScript(`Object.defineProperty(navigator, "language", { get: () => ${JSON.stringify(o.locale)} }); Object.defineProperty(navigator, "languages", { get: () => [${JSON.stringify(o.locale)}] });`);
  }

  /** Stops listening to the tab. */
  dispose(): void { this.off(); }

  /** Mocks the requests whose URL matches the glob (the last added is asked first). */
  async route(url: string, handler: (r: PwRoute) => Promise<void>): Promise<void> {
    this.routes.push({ re: globToRegExp(url), handler });
    if (!this.fetching) {
      this.fetching = true;
      await this.t.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
    }
  }

  /** One paused request: the routes added last first, `fallback` goes to the next, and none left lets it through. */
  private async paused(p: Record<string, unknown>): Promise<void> {
    const id = String(p.requestId);
    const req = p.request as { url: string; method: string };
    const matching = this.routes.filter((r) => r.re.test(req.url)).reverse();
    const go = async (i: number): Promise<void> => {
      const r = matching[i];
      if (!r) return void (await this.t.send("Fetch.continueRequest", { requestId: id }));
      await r.handler(new CdpRoute(this.t, id, req, () => go(i + 1)));
    };
    try {
      await go(0);
    } catch {
      // The page closed or the request is already answered: nothing left to do for it.
      await this.t.send("Fetch.continueRequest", { requestId: id }).catch(() => undefined);
    }
  }

  /** Adds a script that runs in every new page before its own scripts. */
  async addInitScript(fn: string | ((a: { locale: string; phone: boolean }) => void), arg?: { locale: string; phone: boolean }): Promise<void> {
    const source = typeof fn === "string" ? fn : `(${fn.toString()})(${JSON.stringify(arg)})`;
    await this.t.send("Page.addScriptToEvaluateOnNewDocument", { source: `{ const __name = (f) => f; ${source} }` });
  }

  /** Runs an expression in the page and gives its value (waits for a promise). */
  async evaluate(expression: string): Promise<unknown> {
    const r = (await this.t.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })) as { result?: { value?: unknown }; exceptionDetails?: { text?: string; exception?: { description?: string } } };
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? "The page script failed");
    return r.result?.value;
  }

  /**
   * Answers the sockets the board mocks: the handler's messages are collected now and replayed by a fake WebSocket the
   * page gets before its own scripts (every handler in the scenarios only sends, right when the socket opens).
   */
  async routeWebSocket(url: RegExp, handler: (ws: { send(message: string | Buffer): void }) => void): Promise<void> {
    const messages: Array<string | { b64: string }> = [];
    handler({ send: (m) => messages.push(typeof m === "string" ? m : { b64: Buffer.from(m).toString("base64") }) });
    await this.addInitScript(fakeSocketScript(url.source, url.flags, messages));
  }

  /** Opens an address and waits for the page to load. */
  async goto(url: string, o: { waitUntil?: string; timeout?: number } = {}): Promise<unknown> {
    const loaded = new Promise<void>((ok) => { const w = (m: string) => { if (m === "Page.loadEventFired") { this.waiters.delete(w); ok(); } }; this.waiters.add(w); });
    const r = (await this.t.send("Page.navigate", { url })) as { errorText?: string };
    if (r.errorText) throw new Error(`${r.errorText} at ${url}`);
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([loaded, new Promise((_, no) => (timer = setTimeout(() => no(new Error(`Timeout ${o.timeout ?? 30_000} ms opening ${url}`)), o.timeout ?? 30_000)))]).finally(() => clearTimeout(timer));
    return undefined;
  }

  /** Waits the given time. */
  waitForTimeout(ms: number): Promise<void> { return sleep(ms); }
  /** An element by scenario selector (the first match). */
  locator(sel: string): { first(): PwLocator } { const l = new CdpLocator(this, sel); return { first: () => l }; }

  /** A mouse move, and a click when asked, at a point of the page. */
  async mouse(x: number, y: number, click: boolean): Promise<void> {
    await this.t.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    if (!click) return;
    await this.t.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await this.t.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  }

  /** A still picture of the page. */
  screenshot(o: Record<string, unknown>): Promise<Buffer> { return this.capture(o); }

  /**
   * A picture of the page (or of `clip`): still (animations and the caret off), PNG or WebP.
   * @param o - `type` ("png" default, "webp"), `fullPage`.
   * @param clip - A part of the page, in page pixels.
   */
  async capture(o: Record<string, unknown>, clip?: { x: number; y: number; width: number; height: number; scale: number }): Promise<Buffer> {
    const format = o.type === "webp" ? "webp" : "png";
    await this.evaluate(`(() => { if (!document.getElementById("kesher-still")) { const s = document.createElement("style"); s.id = "kesher-still"; s.textContent = ${JSON.stringify(STILL_STYLE)}; document.head.append(s); } })()`);
    let area = clip;
    if (!area && o.fullPage) {
      const m = (await this.t.send("Page.getLayoutMetrics")) as { cssContentSize?: { width: number; height: number }; contentSize?: { width: number; height: number } };
      const c = m.cssContentSize ?? m.contentSize;
      if (c) area = { x: 0, y: 0, width: c.width, height: c.height, scale: 1 };
    }
    const shot = await this.painted(() => this.t.send("Page.captureScreenshot", { format, ...(format === "webp" ? { quality: 85 } : {}), ...(area ? { clip: area, captureBeyondViewport: true } : {}) }));
    return Buffer.from((shot as { data: string }).data, "base64");
  }
}

/** The renderer's browser: each context is a fresh pane tab (a private session) with its own size and language. */
export class CdpRenderBrowser implements PwBrowser {
  /** Can take WebP pictures (design-render.ts then also keeps them). */
  readonly webp = true;
  /** @param tabs - Where the renderer gets its tabs from. */
  constructor(private tabs: CdpTabs) {}

  /** A new context: a fresh private tab with its own size and language. */
  async newContext(o: Record<string, unknown>): Promise<{ newPage(): Promise<PwPage>; close(): Promise<void> }> {
    const tab = await this.tabs.open();
    let page: CdpRenderPage | undefined;
    const v = (o.viewport ?? {}) as { width?: number; height?: number };
    return {
      newPage: async () => {
        page = new CdpRenderPage(tab.transport, tab.painted);
        await page.setup({ width: v.width ?? 1280, height: v.height ?? 800, scale: Number(o.deviceScaleFactor ?? 1), mobile: o.isMobile === true, touch: o.hasTouch === true, locale: String(o.locale ?? "en-US") });
        return page;
      },
      close: async () => {
        page?.dispose();
        await tab.close().catch(() => undefined);
      },
    };
  }
  /** Nothing to close: the tabs close with their contexts. */
  async close(): Promise<void> { /* the tabs close with their contexts */ }
}

/** What {@link paneTabs} needs of the browser bridge (BrowserBridge has both). */
export interface PaneLink {
  hasPane(): boolean;
  paneCall<T>(action: string, args?: Record<string, unknown>): Promise<T>;
  paneCdp(tabId: number): { transport: CdpTransport; painted: <T>(fn: () => Promise<T>) => Promise<T> } | undefined;
}

/**
 * Tabs of the desktop app's browser pane for the renderer: each a new private (in-memory) tab of the model's side.
 * The reply of `pane-new` is the tab id; its debugger attaches a moment later.
 *
 * @param link - The browser bridge.
 * @param wait - How long to wait for the debugger, in ms (a fake in tests).
 * @returns The tabs, or undefined when there is no pane (no desktop app on this computer).
 */
export function paneTabs(link: PaneLink, wait = 5000): CdpTabs | undefined {
  if (!link.hasPane()) return undefined;
  return {
    async open() {
      const id = await link.paneCall<number>("pane-new", { private: true });
      const until = Date.now() + wait;
      for (let c = link.paneCdp(id); ; c = link.paneCdp(id)) {
        if (c) return { transport: c.transport, painted: c.painted, close: async () => void (await link.paneCall("pane-close", { id })) };
        if (Date.now() > until) {
          await link.paneCall("pane-close", { id }).catch(() => undefined);
          throw new Error("The app's browser tab did not start (no debugger).");
        }
        await sleep(50);
      }
    },
  };
}
