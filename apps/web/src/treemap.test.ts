import { test } from "node:test";
import assert from "node:assert/strict";
import { growthFor, squarify } from "./treemap.js";

const box = { x: 0, y: 0, w: 390, h: 240 };

test("tiles fill the box exactly, stay inside it and match their sizes", () => {
  const items = [60, 25, 10, 3, 2].map((value, i) => ({ key: `k${i}`, value }));
  const t = squarify(items, box);
  assert.equal(t.length, 5);
  const area = t.reduce((a, x) => a + x.rect.w * x.rect.h, 0);
  assert.ok(Math.abs(area - box.w * box.h) < 1e-6);
  for (const { rect: r, value } of t) {
    assert.ok(r.x >= -1e-9 && r.y >= -1e-9 && r.x + r.w <= box.w + 1e-6 && r.y + r.h <= box.h + 1e-6, "inside the box");
    assert.ok(Math.abs((r.w * r.h) / (box.w * box.h) - value / 100) < 1e-9, "area follows size");
  }
});

test("no two tiles overlap", () => {
  const t = squarify(Array.from({ length: 30 }, (_, i) => ({ key: `k${i}`, value: 1 + ((i * 7) % 13) })), box);
  for (let a = 0; a < t.length; a++)
    for (let b = a + 1; b < t.length; b++) {
      const p = t[a]!.rect;
      const q = t[b]!.rect;
      const ox = Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x);
      const oy = Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y);
      assert.ok(ox < 1e-6 || oy < 1e-6, `${t[a]!.key} overlaps ${t[b]!.key}`);
    }
});

test("zero, negative and non-finite sizes are dropped; an empty or flat box gives nothing; largest comes first", () => {
  assert.deepEqual(squarify([{ key: "a", value: 0 }, { key: "b", value: -3 }, { key: "c", value: Infinity }], box), []);
  assert.deepEqual(squarify([{ key: "a", value: 1 }], { x: 0, y: 0, w: 0, h: 50 }), []);
  const t = squarify([{ key: "s", value: 1 }, { key: "big", value: 9 }], box);
  assert.equal(t[0]!.key, "big");
});

test("growth of a folder is the largest of itself and what is inside it, never summed; case and slashes ignored", () => {
  const items = [{ path: "C:\\Users\\x\\Games", grew: 5 }, { path: "C:\\Users\\x\\Games\\Big", grew: 9 }, { path: "C:\\Users\\x\\GamesOld", grew: 99 }];
  assert.equal(growthFor("c:/users/x/games", items), 9);
  assert.equal(growthFor("C:\\Users\\x\\Games\\Big", items), 9);
  assert.equal(growthFor("C:\\Users\\x\\Other", items), 0);
});
