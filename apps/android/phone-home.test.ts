import assert from "node:assert/strict";
import { test } from "node:test";

/** The phone app's Home tab (www/phone-home.js), drawn into a small stand-in for the page. */
class Node {
  attrs: Record<string, string> = {};
  kids: Array<Node | string> = [];
  hidden = false;
  textContent = "";
  setAttribute(k: string, v: string) { this.attrs[k] = v; }
  addEventListener() {}
  append(...kids: Array<Node | string>) { this.kids.push(...kids); }
  replaceChildren(...kids: Array<Node | string>) { this.kids = kids; }
  closest() { return null; }
  get firstChild() { return this.kids[0] ?? null; }
  get text(): string { return this.textContent + this.kids.map((k) => (typeof k === "string" ? k : k.text)).join(" | "); }
}

const COMPUTERS = JSON.stringify([{ token: "kd_test", name: "Desk", links: ["http://192.168.1.2:7420"], lastUsed: "2026-01-01T00:00:00Z" }]);
const store = new Map<string, string>([["kesherai-computers", COMPUTERS]]);
Object.assign(globalThis, {
  window: {},
  document: { createElement: () => new Node(), visibilityState: "visible" },
  localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
});

const url = "./www/phone-home.js"; // flake-scan-ok: a fixed relative path, not an absolute one
type Render = (root: Node, d: Record<string, unknown>) => void;
const load = async () => ((await import(url)) as { renderHome: Render }).renderHome; // flake-scan-ok: a fixed relative path

const deps = (parts: Record<string, boolean>) => ({
  T: (_he: string, en: string) => en,
  he: false,
  parts,
  getJson: async (u: string) => (u.endsWith("/api/health") ? {} : u.endsWith("/api/pc-status") ? { cards: [] } : []),
  postJson: async () => ({ status: 200, data: {} }),
  open: () => {},
  nano: async () => false,
  pill: () => {},
});
const settle = () => new Promise((r) => setTimeout(r, 20));

test("Home with the computer on offers voice and translate only while Voice is on", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const renderHome = await load();
  for (const voice of [true, false]) {
    const root = new Node();
    renderHome(root, deps({ voice }));
    await settle();
    assert.match(root.text, /Open KesherAI on the computer/);
    assert.match(root.text, /Idea/);
    assert.equal(/Translate/.test(root.text), voice);
    assert.equal(/Voice/.test(root.text), voice);
  }
});

test("drawing Home again keeps what is on it until the computer answers, not a new 'Checking'", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const renderHome = await load();
  const root = new Node();
  renderHome(root, deps({ voice: true }));
  assert.match(root.text, /Checking the computer/);
  await settle();
  renderHome(root, deps({ voice: true }));
  assert.doesNotMatch(root.text, /Checking the computer/);
  assert.match(root.text, /Open KesherAI on the computer/);
  await settle();
  assert.match(root.text, /Open KesherAI on the computer/);
});
