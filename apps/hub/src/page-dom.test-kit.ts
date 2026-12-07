/**
 * A tiny stand-in for the browser, for the hub page's render tests (page-views.test.ts). The page builds its screens
 * with `document.createElement`, attributes, listeners and `append` only (dom.ts), so a few small classes are enough
 * to draw every view in Node and read back its text, without a DOM library. Also: an in-memory IndexedDB (kv.ts), a
 * fake `fetch` answered by the test, and a WebSocket that never connects. Test-only; the Worker never imports it.
 */

type Listener = (e: unknown) => void;

/** A node: children, a parent and its text. */
export class FakeNode {
  childNodes: FakeNode[] = [];
  parentNode: FakeElement | null = null;
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
}

/** A text node. */
export class FakeText extends FakeNode {
  constructor(public data: string) {
    super();
  }
  override get textContent(): string {
    return this.data;
  }
}

/** An element: attributes, listeners, children and the few properties the page sets. */
export class FakeElement extends FakeNode {
  readonly tagName: string;
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Listener[]>();
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  disabled = false;
  checked = false;
  scrollTop = 0;
  selectionStart = 0;
  value?: string;

  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
    if (["INPUT", "TEXTAREA", "SELECT", "OPTION"].includes(this.tagName)) this.value = "";
  }
  override get textContent(): string {
    return super.textContent;
  }
  override set textContent(t: string) {
    this.replaceChildren(t);
  }
  get children(): FakeElement[] {
    return this.childNodes.filter((c): c is FakeElement => c instanceof FakeElement);
  }
  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null;
  }
  get id(): string {
    return this.attrs.get("id") ?? "";
  }
  get className(): string {
    return this.attrs.get("class") ?? "";
  }
  set className(c: string) {
    this.attrs.set("class", c);
  }
  get classList() {
    const list = () => this.className.split(/\s+/).filter(Boolean);
    const set = (l: string[]) => (this.className = l.join(" "));
    return {
      contains: (c: string) => list().includes(c),
      add: (...cs: string[]) => set([...new Set([...list(), ...cs])]),
      remove: (...cs: string[]) => set(list().filter((x) => !cs.includes(x))),
      toggle: (c: string, force?: boolean) => {
        const on = force ?? !list().includes(c);
        set(on ? [...new Set([...list(), c])] : list().filter((x) => x !== c));
        return on;
      },
    };
  }
  set innerHTML(_: string) {
    this.childNodes = [];
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  hasAttribute(k: string): boolean {
    return this.attrs.has(k);
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  toggleAttribute(k: string, force?: boolean): boolean {
    const on = force ?? !this.attrs.has(k);
    if (on) this.attrs.set(k, "");
    else this.attrs.delete(k);
    return on;
  }
  addEventListener(type: string, fn: Listener): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  removeEventListener(type: string, fn: Listener): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn));
  }
  /** Calls the element's listeners of one type (a click in the test). */
  fire(type: string, e: Record<string, unknown> = {}): void {
    for (const fn of this.listeners.get(type) ?? []) fn({ target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...e });
  }
  private adopt(c: FakeNode | string): FakeNode {
    const n = typeof c === "string" ? new FakeText(c) : c;
    n.parentNode?.removeChild(n);
    n.parentNode = this;
    return n;
  }
  append(...cs: Array<FakeNode | string>): void {
    for (const c of cs) this.childNodes.push(this.adopt(c));
  }
  appendChild<T extends FakeNode>(c: T): T {
    this.append(c);
    return c;
  }
  prepend(...cs: Array<FakeNode | string>): void {
    this.childNodes.unshift(...cs.map((c) => this.adopt(c)));
  }
  insertBefore<T extends FakeNode>(c: T, ref: FakeNode | null): T {
    const n = this.adopt(c);
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    if (i < 0) this.childNodes.push(n);
    else this.childNodes.splice(i, 0, n);
    return c;
  }
  removeChild<T extends FakeNode>(c: T): T {
    this.childNodes = this.childNodes.filter((x) => x !== c);
    c.parentNode = null;
    return c;
  }
  replaceChildren(...cs: Array<FakeNode | string>): void {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    this.append(...cs);
  }
  replaceWith(...cs: Array<FakeNode | string>): void {
    const p = this.parentNode;
    if (!p) return;
    const i = p.childNodes.indexOf(this);
    p.removeChild(this);
    p.childNodes.splice(i, 0, ...cs.map((c) => p.adopt(c)));
  }
  remove(): void {
    this.parentNode?.removeChild(this);
  }
  contains(n: FakeNode | null): boolean {
    for (let x = n; x; x = x.parentNode) if (x === this) return true;
    return false;
  }
  closest(): null {
    return null;
  }
  /** Every element under this one (depth first). */
  all(): FakeElement[] {
    return this.children.flatMap((c) => [c, ...c.all()]);
  }
  /** Tag names, `#id` and `.class` selectors, comma separated (enough for the page). */
  querySelectorAll(sel: string): FakeElement[] {
    const parts = sel.split(",").map((s) => s.trim().split(/\s+/).pop()!);
    const hit = (el: FakeElement, s: string) => (s.startsWith("#") ? el.id === s.slice(1) : s.startsWith(".") ? el.classList.contains(s.slice(1)) : el.tagName === s.toUpperCase());
    return this.all().filter((el) => parts.some((s) => hit(el, s)));
  }
  querySelector(sel: string): FakeElement | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
  focus(): void {
    fakeDocument.activeElement = this;
  }
  blur(): void {}
  click(): void {
    this.fire("click");
  }
  select(): void {}
  setSelectionRange(): void {}
  scrollIntoView(): void {}
  scrollTo(): void {}
  showModal(): void {}
  close(): void {}
  getBoundingClientRect() {
    return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
}

const html = new FakeElement("html");
const body = new FakeElement("body");
html.append(body);

/** The fake `document`. */
export const fakeDocument = {
  documentElement: html,
  body,
  head: new FakeElement("head"),
  activeElement: null as FakeElement | null,
  scrollingElement: { scrollTop: 0 },
  visibilityState: "visible",
  hidden: false,
  createElement: (t: string) => new FakeElement(t),
  createTextNode: (t: string) => new FakeText(t),
  createDocumentFragment: () => new FakeElement("#fragment"),
  getElementById: (id: string) => html.all().find((e) => e.id === id) ?? null,
  querySelector: (s: string) => html.querySelector(s),
  querySelectorAll: (s: string) => html.querySelectorAll(s),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
};

/** In-memory IndexedDB with the one `kv` store the page uses (kv.ts). Seed it with {@link fakeKv}. */
export const fakeKv = new Map<string, unknown>();

function later<T extends { onsuccess?: () => void; result?: unknown }>(r: T, result: unknown): T {
  setTimeout(() => {
    r.result = result;
    r.onsuccess?.();
  }, 0);
  return r;
}

const fakeIdb = {
  open: () => {
    const db = {
      createObjectStore: () => undefined,
      transaction: () => {
        const tx: { oncomplete?: () => void; onerror?: () => void; error: null; objectStore: () => unknown } = {
          error: null,
          objectStore: () => ({
            get: (k: string) => later({} as { onsuccess?: () => void; result?: unknown }, structuredClone(fakeKv.get(k))),
            put: (v: unknown, k: string) => void fakeKv.set(k, v),
            delete: (k: string) => void fakeKv.delete(k),
          }),
        };
        setTimeout(() => tx.oncomplete?.(), 0);
        return tx;
      },
    };
    return later({} as { onsuccess?: () => void; result?: unknown }, db);
  },
};

/** What the fake `fetch` answers for a path (the test sets it); anything not listed gets a 503. */
export const fakeRoutes = new Map<string, () => unknown>();

/** Errors the page logged (`console.error`), so a test can say none happened. */
export const loggedErrors: unknown[] = [];

/** Window listeners the page added (hashchange, visibilitychange…), so the test can fire them. */
export const windowListeners = new Map<string, Listener[]>();

/** Installs the fake browser on `globalThis` (once; later calls do nothing). */
export function installFakeBrowser(hash = "#dash"): void {
  const g = globalThis as Record<string, unknown>;
  if (g.document === fakeDocument) return;
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, String(v)), removeItem: (k: string) => void store.delete(k), clear: () => store.clear() };
  const define = (k: string, v: unknown) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  define("document", fakeDocument);
  define("Node", FakeNode);
  define("HTMLElement", FakeElement);
  define("Element", FakeElement);
  define("localStorage", storage);
  define("sessionStorage", storage);
  define("indexedDB", fakeIdb);
  define("navigator", { language: "he-IL", userAgent: "node-test", onLine: true });
  define("location", {
    hash,
    origin: "https://hub.test",
    href: `https://hub.test/${hash}`,
    pathname: "/",
    search: "",
    host: "hub.test",
    hostname: "hub.test",
    protocol: "https:",
    reload: () => undefined,
    assign: () => undefined,
    replace: () => undefined,
  });
  define("history", { replaceState: () => undefined, pushState: () => undefined });
  define("window", globalThis);
  define("addEventListener", (t: string, fn: Listener) => void windowListeners.set(t, [...(windowListeners.get(t) ?? []), fn]));
  define("removeEventListener", () => undefined);
  define("scrollTo", () => undefined);
  define("matchMedia", () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }));
  define("requestAnimationFrame", (fn: () => void) => setTimeout(fn, 0));
  define("WebSocket", class {
    readyState = 0;
    send(): void {}
    close(): void {}
    addEventListener(): void {}
  });
  define("fetch", async (input: string | { url: string }) => {
    const path = new URL(typeof input === "string" ? input : input.url, "https://hub.test").pathname;
    const route = fakeRoutes.get(path);
    const data = route ? route() : { error: "test" };
    const status = route ? 200 : 503;
    const res = { ok: status === 200, status, json: async () => data, text: async () => JSON.stringify(data), clone: () => res };
    return res;
  });
  const error = console.error;
  console.error = (...a: unknown[]) => {
    loggedErrors.push(a[0]);
    if (process.env.KESHER_TEST_VERBOSE) error(...a);
  };
}

/**
 * Waits for the page's pending timers and promises (the fake IndexedDB and fetch answer on the next turn).
 *
 * @param turns - How many timer turns to wait.
 */
export async function settle(turns = 20): Promise<void> {
  for (let i = 0; i < turns; i++) await new Promise((r) => setTimeout(r, 0));
}
