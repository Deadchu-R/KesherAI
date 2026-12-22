import { test } from "node:test";
import assert from "node:assert/strict";
import { mountUniver, type EmbedDocument, type EmbedElement, type UniverFactory } from "./univer-embed.js";

type Fn = (e: unknown) => void;

class FakeEl implements EmbedElement {
  dir = "";
  className = "";
  dataset: Record<string, string | undefined> = {};
  children: FakeEl[] = [];
  parent: FakeEl | null = null;
  handlers = new Map<string, Set<Fn>>();
  appendChild(c: EmbedElement): void {
    const e = c as FakeEl;
    e.parent = this;
    this.children.push(e);
  }
  remove(): void {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  addEventListener(t: string, f: Fn): void {
    let s = this.handlers.get(t);
    if (!s) { s = new Set(); this.handlers.set(t, s); }
    s.add(f);
  }
  removeEventListener(t: string, f: Fn): void {
    this.handlers.get(t)?.delete(f);
  }
  count(): number {
    let n = 0;
    for (const s of this.handlers.values()) n += s.size;
    return n;
  }
}
const doc: EmbedDocument = { createElement: () => new FakeEl() };

test("mount and dispose workbooks and docs leaks no listeners or nodes", () => {
  const host = new FakeEl();
  const win = new FakeEl();
  let live = 0;
  const make: UniverFactory = () => { live++; return { dispose: () => { live--; } }; };
  for (let i = 0; i < 20; i++) {
    const m = mountUniver(doc, host, make, { kind: i % 2 ? "doc" : "sheet", rtl: true, dark: true });
    m.listen(win, "resize", () => {});
    m.listen(m.root, "keydown", () => {});
    assert.equal(host.children.length, 1);
    m.dispose();
    m.dispose();
  }
  assert.equal(host.children.length, 0);
  assert.equal(win.count(), 0);
  assert.equal(live, 0);
});

test("RTL and dark styling reach the root; a failing factory leaves no node", () => {
  const host = new FakeEl();
  const m = mountUniver(doc, host, () => ({ dispose() {} }), { kind: "sheet", rtl: true, dark: true });
  assert.equal(m.root.dir, "rtl");
  assert.match(m.root.className, /univer-dark/);
  assert.throws(() => mountUniver(doc, host, () => { throw new Error("x"); }, { kind: "doc" }));
  assert.equal(host.children.length, 1);
});
