import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { GLYPHS } from "./glyphs.js";

/**
 * The end points of an SVG path (absolute or relative), enough to check a drawing stays on the 24 px canvas.
 *
 * @param d - The path data.
 */
function endPoints(d: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const arity: Record<string, number> = { m: 2, l: 2, t: 2, h: 1, v: 1, a: 7, c: 6, s: 4, q: 4, z: 0 };
  let x = 0, y = 0, sx = 0, sy = 0;
  for (const seg of d.match(/[a-zA-Z][^a-zA-Z]*/g) ?? []) {
    const cmd = seg[0]!;
    const rel = cmd === cmd.toLowerCase();
    const k = cmd.toLowerCase();
    const n = (seg.slice(1).match(/-?\d*\.?\d+/g) ?? []).map(Number);
    const step = arity[k]!;
    if (k === "z") { x = sx; y = sy; continue; }
    for (let i = 0; i + step <= n.length; i += step) {
      const a = n.slice(i, i + step);
      if (k === "h") x = rel ? x + a[0]! : a[0]!;
      else if (k === "v") y = rel ? y + a[0]! : a[0]!;
      else {
        const ex = a[step - 2]!, ey = a[step - 1]!;
        x = rel ? x + ex : ex;
        y = rel ? y + ey : ey;
      }
      out.push([x, y]);
      if (k === "m" && i === 0) { sx = x; sy = y; }
    }
  }
  return out;
}

test("icon audit: every drawing stays inside the 24 px canvas with room for the stroke", () => {
  for (const [name, paths] of Object.entries(GLYPHS)) {
    for (const d of paths) for (const [x, y] of endPoints(d)) {
      assert.ok(x >= 1.5 && x <= 22.5 && y >= 1.5 && y <= 22.5, `${name}: point ${x},${y} leaves the canvas`);
    }
  }
});

test("icon audit: no paint in the data, at most 2 decimals, no two names with the same drawing", () => {
  const seen = new Map<string, string>();
  for (const [name, paths] of Object.entries(GLYPHS)) {
    assert.ok(paths.length > 0, `${name} is empty`);
    for (const d of paths) {
      assert.ok(!/fill|stroke|style|</.test(d), `${name} carries paint`);
      for (const num of d.match(/\d+\.\d+/g) ?? []) assert.ok(num.split(".")[1]!.length <= 2, `${name}: ${num} has more than 2 decimals`);
    }
    const key = paths.join("|");
    assert.ok(!seen.has(key), `${name} duplicates ${seen.get(key)}`);
    seen.set(key, name);
  }
});

test("icon audit: one stroke width, round ends and no fill for all icons (the shared component)", () => {
  const src = readFileSync(fileURLToPath(new URL("./Glyph.tsx", import.meta.url)), "utf8");
  assert.match(src, /fill="none" stroke="currentColor" strokeWidth="1\.6" strokeLinecap="round" strokeLinejoin="round"/);
  assert.equal((src.match(/strokeWidth=/g) ?? []).length, 1);
});

test("icon audit: paired arrows match (upload is a plain arrow like download, not a circled one)", () => {
  assert.ok(!GLYPHS.upload!.some((d) => d.includes("a8.5 8.5")));
});
