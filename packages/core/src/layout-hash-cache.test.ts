import assert from "node:assert/strict";
import { test } from "node:test";
import { LayoutHashCache, layoutHash } from "./layout-hash-cache.js";

const LAYOUT_A = ["button:Save", "link:Home", "textbox:Search"];
const LAYOUT_B = ["button:Save", "link:Home", "textbox:Search", "button:Delete"];

test("layoutHash is order-independent and changes with the layout", () => {
  assert.equal(layoutHash(LAYOUT_A), layoutHash([...LAYOUT_A].reverse()));
  assert.notEqual(layoutHash(LAYOUT_A), layoutHash(LAYOUT_B));
});

test("a recorded target replays on the same layout without re-resolving", () => {
  const cache = new LayoutHashCache(":memory:");
  const hash = layoutHash(LAYOUT_A);
  const first = cache.record(LAYOUT_A, "https://example.test/", "click", "Save", "button");
  assert.equal(first.hits, 0);
  assert.equal(first.layoutHash, hash);

  const replayed = cache.lookup(hash, "https://example.test/", "click", "Save", "button");
  assert.ok(replayed);
  assert.equal(replayed.hits, 1);
  assert.equal(replayed.name, "Save");
  cache.close();
});

test("a changed layout does not replay a stale target", () => {
  const cache = new LayoutHashCache(":memory:");
  cache.record(LAYOUT_A, "https://example.test/", "click", "Save", "button");
  assert.equal(
    cache.lookup(layoutHash(LAYOUT_B), "https://example.test/", "click", "Save", "button"),
    undefined,
  );
  cache.close();
});

test("forLayout returns targets most recently used first", () => {
  const cache = new LayoutHashCache(":memory:");
  const hash = layoutHash(LAYOUT_A);
  cache.record(LAYOUT_A, "https://example.test/", "click", "Save", "button");
  cache.record(LAYOUT_A, "https://example.test/", "click", "Home", "link");
  const targets = cache.forLayout(hash);
  assert.equal(targets.length, 2);
  assert.equal(targets[0]?.name, "Home");
  cache.close();
});

test("invalidate drops only that layout's targets", () => {
  const cache = new LayoutHashCache(":memory:");
  cache.record(LAYOUT_A, "https://example.test/", "click", "Save", "button");
  cache.record(LAYOUT_B, "https://example.test/", "click", "Delete", "button");
  assert.equal(cache.size(), 2);
  assert.equal(cache.invalidate(layoutHash(LAYOUT_A)), 1);
  assert.equal(cache.size(), 1);
  cache.close();
});
