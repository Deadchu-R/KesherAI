import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";
import type { KesherPageSnapshot } from "./browser-snapshot.js";

const here = dirname(fileURLToPath(import.meta.url));
const walkerSource = readFileSync(join(here, "browser-snapshot-walker.js"), "utf8");

interface StubRect {
  x: number;
  y: number;
  width: number;
  height: number;
  top: number;
  left: number;
  bottom: number;
  right: number;
}

class StubElement {
  tagName: string;
  attributes = new Map<string, string>();
  children: StubElement[] = [];
  childNodes: Array<{ nodeType: number; textContent: string }> = [];
  shadowRoot: StubShadowRoot | null = null;
  parentElement: StubElement | null = null;
  style: Record<string, string> = {};
  value = "";
  checked = false;
  disabled = false;
  type = "";
  id = "";
  rect: StubRect = { x: 0, y: 0, width: 100, height: 40, top: 0, left: 0, bottom: 40, right: 100 };
  ownerDocument: StubDocument | null = null;

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === "id") this.id = value;
  }

  contains(other: StubElement | null): boolean {
    if (!other) return false;
    if (other === this) return true;
    for (const child of this.children) if (child.contains(other)) return true;
    if (this.shadowRoot) {
      for (const child of this.shadowRoot.children) if (child.contains(other)) return true;
    }
    return false;
  }

  getBoundingClientRect(): StubRect {
    return this.rect;
  }

  appendChild(child: StubElement): void {
    child.parentElement = this;
    child.ownerDocument = this.ownerDocument;
    this.children.push(child);
    this.childNodes.push({ nodeType: 1, textContent: "" });
  }

  addText(text: string): void {
    this.childNodes.push({ nodeType: 3, textContent: text });
  }

  attachShadow(_init: { mode: string }): StubShadowRoot {
    this.shadowRoot = new StubShadowRoot(this);
    return this.shadowRoot;
  }
}

class StubShadowRoot {
  children: StubElement[] = [];
  host: StubElement;
  constructor(host: StubElement) {
    this.host = host;
  }
  appendChild(child: StubElement): void {
    child.parentElement = this.host;
    child.ownerDocument = this.host.ownerDocument;
    this.children.push(child);
  }
}

class StubDocument {
  body: StubElement | null = null;
  documentElement = new StubElement("html");
  elementsById = new Map<string, StubElement>();
  elementFromPointFn: ((x: number, y: number) => StubElement | null) | null = null;

  createElement(tag: string): StubElement {
    const el = new StubElement(tag);
    el.ownerDocument = this;
    return el;
  }

  getElementById(id: string): StubElement | null {
    return this.elementsById.get(id) ?? null;
  }

  querySelector(sel: string): StubElement | null {
    const m = sel.match(/^label\[for="(.+)"\]$/);
    if (m) {
      for (const el of this.elementsById.values()) {
        if (el.tagName === "LABEL" && el.getAttribute("for") === m[1]) return el;
      }
    }
    return null;
  }

  elementFromPoint(x: number, y: number): StubElement | null {
    if (this.elementFromPointFn) return this.elementFromPointFn(x, y);
    const find = (el: StubElement): StubElement | null => {
      const r = el.rect;
      if (x < r.left || x > r.right || y < r.top || y > r.bottom) return null;
      for (const child of el.children) {
        const hit = find(child);
        if (hit) return hit;
      }
      return el;
    };
    return this.body ? find(this.body) : null;
  }

  register(el: StubElement): void {
    if (el.id) this.elementsById.set(el.id, el);
    for (const child of el.children) this.register(child);
    if (el.shadowRoot) {
      for (const child of el.shadowRoot.children) this.register(child);
    }
  }
}

function buildDoc(
  bodyBuilder: (doc: StubDocument) => StubElement,
  opts?: {
    viewport?: { width: number; height: number };
    scroll?: { x: number; y: number };
    elementFromPoint?: (x: number, y: number) => StubElement | null;
  },
): { doc: StubDocument; body: StubElement } {
  const doc = new StubDocument();
  if (opts?.elementFromPoint) doc.elementFromPointFn = opts.elementFromPoint;
  const body = bodyBuilder(doc);
  doc.body = body;
  doc.register(body);
  return { doc, body };
}

function runWalker(
  doc: StubDocument,
  viewport = { width: 1280, height: 800 },
  scroll = { x: 0, y: 0 },
): KesherPageSnapshot {
  const sandbox: Record<string, unknown> = {
    window: {
      innerWidth: viewport.width,
      innerHeight: viewport.height,
      scrollX: scroll.x,
      scrollY: scroll.y,
    },
    location: { href: "https://example.com/app" },
    document: doc,
    getComputedStyle: (el: StubElement) => ({
      display: el.style.display ?? "block",
      visibility: el.style.visibility ?? "visible",
      opacity: el.style.opacity ?? "1",
    }),
    HTMLElement: StubElement,
    Node: { TEXT_NODE: 3 },
    CSS: { escape: (s: string) => s.replace(/"/g, '\\"') },
  };
  // The walker assigns collectKesherSnapshot onto the provided global; in
  // our vm sandbox that global is the sandbox object itself.
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox.window as any;
  vm.createContext(sandbox);
  vm.runInContext(walkerSource, sandbox);
  const fn = (sandbox as any).collectKesherSnapshot as (() => KesherPageSnapshot) | undefined;
  if (!fn) throw new Error("walker did not expose collectKesherSnapshot");
  return fn();
}

function flatten(nodes: KesherPageSnapshot["tree"]): Array<KesherPageSnapshot["tree"][number]> {
  const out: Array<KesherPageSnapshot["tree"][number]> = [];
  const stack = [...nodes];
  while (stack.length) {
    const n = stack.pop()!;
    out.push(n);
    for (let i = n.children.length - 1; i >= 0; i--) stack.push(n.children[i]);
  }
  return out;
}

describe("mobile browser snapshot walker", () => {
  it("emits stable uids, accessible names and bbox for interactive nodes", () => {
    const { doc } = buildDoc((d) => {
      const body = d.createElement("body");
      const nav = d.createElement("nav");
      nav.setAttribute("aria-label", "Main");
      const link = d.createElement("a");
      link.setAttribute("href", "/profile");
      link.id = "p";
      link.addText("Profile");
      nav.appendChild(link);
      const btn = d.createElement("button");
      btn.setAttribute("aria-expanded", "false");
      btn.addText("Billing");
      nav.appendChild(btn);
      body.appendChild(nav);

      const main = d.createElement("main");
      const label = d.createElement("label");
      label.setAttribute("for", "ep");
      label.addText("API Endpoint");
      main.appendChild(label);
      const input = d.createElement("input");
      input.id = "ep";
      input.value = "http://127.0.0.1:8080";
      main.appendChild(input);
      const checkbox = d.createElement("input");
      checkbox.type = "checkbox";
      checkbox.setAttribute("aria-checked", "true");
      checkbox.checked = true;
      main.appendChild(checkbox);
      body.appendChild(main);
      return body;
    });

    const snap = runWalker(doc);
    assert.equal(snap.meta.url, "https://example.com/app");
    assert.ok(snap.meta.viewport.width > 0);
    const flat = flatten(snap.tree);
    const link = flat.find((n) => n.role === "link");
    assert.ok(link);
    assert.equal(link!.name, "Profile");
    assert.match(link!.uid, /^e\d+$/);
    assert.equal(link!.bbox.length, 4);

    const button = flat.find((n) => n.role === "button" && n.name === "Billing");
    assert.ok(button);
    assert.equal(button!.expanded, false);

    const input = flat.find((n) => n.role === "textbox");
    assert.ok(input);
    assert.equal(input!.value, "http://127.0.0.1:8080");

    const checkbox = flat.find((n) => n.role === "checkbox");
    assert.ok(checkbox);
    assert.equal(checkbox!.checked, true);
  });

  it("traverses open shadow roots and includes their children", () => {
    const { doc } = buildDoc((d) => {
      const body = d.createElement("body");
      const host = d.createElement("div");
      host.id = "host";
      const root = host.attachShadow({ mode: "open" });
      const btn = d.createElement("button");
      btn.addText("Shadow Action");
      root.appendChild(btn);
      body.appendChild(host);
      return body;
    });

    const snap = runWalker(doc);
    const flat = flatten(snap.tree);
    const shadowBtn = flat.find((n) => n.role === "button" && n.name === "Shadow Action");
    assert.ok(shadowBtn, "shadow DOM button should appear in the snapshot");
    assert.match(shadowBtn!.uid, /^e\d+$/);
  });

  it("traverses nested shadow roots and preserves accessible names", () => {
    const { doc } = buildDoc((d) => {
      const body = d.createElement("body");
      const outer = d.createElement("div");
      outer.id = "outer";
      const outerRoot = outer.attachShadow({ mode: "open" });
      const innerHost = d.createElement("section");
      innerHost.setAttribute("aria-label", "Inner Host");
      const innerRoot = innerHost.attachShadow({ mode: "open" });
      const link = d.createElement("a");
      link.setAttribute("href", "#deep");
      link.addText("Deep Link");
      innerRoot.appendChild(link);
      outerRoot.appendChild(innerHost);
      body.appendChild(outer);
      return body;
    });

    const snap = runWalker(doc);
    const flat = flatten(snap.tree);
    const deepLink = flat.find((n) => n.role === "link" && n.name === "Deep Link");
    assert.ok(deepLink, "nested shadow DOM content should be collected");
    const innerSection = flat.find((n) => n.role === "section" && n.name === "Inner Host");
    assert.ok(innerSection, "inner shadow host should keep its accessible name");
  });

  it("marks elements hidden behind an overlay as not visible", () => {
    let overlayEl: StubElement | null = null;
    const { doc } = buildDoc(
      (d) => {
        const body = d.createElement("body");
        const covered = d.createElement("button");
        covered.id = "covered";
        covered.addText("Covered");
        covered.rect = { x: 20, y: 20, width: 100, height: 40, top: 20, left: 20, bottom: 60, right: 120 };
        body.appendChild(covered);

        const overlay = d.createElement("div");
        overlay.id = "overlay";
        overlay.rect = { x: 0, y: 0, width: 300, height: 300, top: 0, left: 0, bottom: 300, right: 300 };
        overlayEl = overlay;
        body.appendChild(overlay);

        const free = d.createElement("button");
        free.id = "free";
        free.addText("Free");
        free.rect = { x: 20, y: 400, width: 100, height: 40, top: 400, left: 20, bottom: 440, right: 120 };
        body.appendChild(free);
        return body;
      },
      {
        elementFromPoint: (x, y) => {
          if (
            overlayEl &&
            x >= overlayEl.rect.left &&
            x <= overlayEl.rect.right &&
            y >= overlayEl.rect.top &&
            y <= overlayEl.rect.bottom
          ) {
            return overlayEl;
          }
          return null;
        },
      },
    );

    const snap = runWalker(doc);
    const flat = flatten(snap.tree);
    const covered = flat.find((n) => n.name === "Covered");
    const free = flat.find((n) => n.name === "Free");
    assert.ok(covered);
    assert.ok(free);
    assert.equal(covered!.visible, false);
    assert.equal(free!.visible, true);
  });
});