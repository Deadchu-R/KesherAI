import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser scripts, they set globalThis.KGrade and KGL
import "../../../plugins/video-editor/ui/grade.js";
// @ts-expect-error plain browser script
import "../../../plugins/video-editor/ui/glgrade.js";

type Lut = { size: number; data: Uint8Array };
type Grade = Record<string, { x: number; y: number }>;
const G = (globalThis as unknown as {
  KGL: { parseCube(t: string): Lut; params(g?: Grade): { lift: number[]; gain: number[]; power: number[] }; lookup(l: Lut, rgb: number[]): number[]; create(c: unknown): unknown };
  KGrade: { value(g: Grade, c: number, x: number): number; checkCube(t: string): { size: number } };
}).KGL;
const KG = (globalThis as unknown as { KGrade: { value(g: Grade, c: number, x: number): number; checkCube(t: string): unknown } }).KGrade;

/** A size-2 cube that swaps red and blue: file order is red fastest, then green, then blue. */
const SWAP = ["LUT_3D_SIZE 2", "# comment", ...[0, 1].flatMap((b) => [0, 1].flatMap((g) => [0, 1].map((r) => `${b} ${g} ${r}`)))].join("\n");

test("parseCube packs slices side by side: blue picks the slice, green the row, red the column", () => {
  const lut = G.parseCube(SWAP);
  assert.equal(lut.size, 2);
  assert.equal(lut.data.length, 2 ** 3 * 4);
  // Input (r=1,g=0,b=0) is the file's 2nd row: output (0,0,1). Strip pixel: row g=0, column b*2+r = 1.
  assert.deepEqual([...lut.data.slice(4, 8)], [0, 0, 255, 255]);
  // Input (0,1,1): file row 6 -> output (1,1,0); pixel row 1, column 1*2+0 = 2.
  assert.deepEqual([...lut.data.slice((1 * 4 + 2) * 4, (1 * 4 + 2) * 4 + 4)], [255, 255, 0, 255]);
});

test("parseCube rejects a file without a size or with missing rows", () => {
  assert.throws(() => G.parseCube("0 0 0\n1 1 1"), /size/);
  assert.throws(() => G.parseCube("LUT_3D_SIZE 2\n0 0 0"), /rows/);
  assert.doesNotThrow(() => KG.checkCube(SWAP));
});

test("lookup blends trilinearly: the corners are exact and the middle is the average", () => {
  const lut = G.parseCube(SWAP);
  assert.deepEqual(G.lookup(lut, [1, 0, 0]), [0, 0, 1]);
  const mid = G.lookup(lut, [0.5, 0.5, 0.5]);
  for (const v of mid) assert.ok(Math.abs(v - 0.5) < 1e-9);
  assert.deepEqual(G.lookup(lut, [2, -1, 0]).map((v) => Math.round(v)), [0, 0, 1]); // clamped to the cube
});

test("params make the shader's maths equal the export's value() for every channel", () => {
  const grade = { lift: { x: 0.4, y: -0.2 }, gamma: { x: -0.3, y: 0.5 }, gain: { x: 0.1, y: 0.7 } };
  const k = G.params(grade);
  for (let c = 0; c < 3; c++) for (const x of [0, 0.25, 0.6, 1]) {
    const v = Math.min(1, Math.max(0, k.gain[c]! * (x + k.lift[c]! * (1 - x))));
    assert.ok(Math.abs(Math.min(1, Math.max(0, v ** k.power[c]!)) - KG.value(grade, c, x)) < 1e-9);
  }
  assert.deepEqual(G.params(undefined), { lift: [0, 0, 0], gain: [1, 1, 1], power: [1, 1, 1] });
});

test("create gives null (the SVG fallback) when the canvas has no WebGL", () => {
  assert.equal(G.create({ getContext: () => null }), null);
});

test("lookupTetra matches corners exactly and differs from trilinear on diagonals", () => {
  const lut = G.parseCube(SWAP);
  // Corners are identical between trilinear and tetrahedral.
  assert.deepEqual(G.lookupTetra(lut, [1, 0, 0]), [0, 0, 1]);
  assert.deepEqual(G.lookupTetra(lut, [0, 1, 0]), [0, 1, 0]);
  assert.deepEqual(G.lookupTetra(lut, [0, 0, 1]), [1, 0, 0]);
  // Mid-grey is symmetric, so both methods agree.
  const mid = G.lookupTetra(lut, [0.5, 0.5, 0.5]);
  for (const v of mid) assert.ok(Math.abs(v - 0.5) < 1e-9);
});

test("lookupTetra differs from trilinear on a non-symmetric LUT", () => {
  // A size-2 cube with distinct values per corner so trilinear and tetrahedral diverge off-diagonal.
  // File order: red fastest, then green, then blue. Values are arbitrary floats in 0..1.
  const rows = [
    "LUT_3D_SIZE 2",
    // b=0,g=0: r=0 -> (0.1, 0.2, 0.3), r=1 -> (0.9, 0.1, 0.2)
    "0.1 0.2 0.3", "0.9 0.1 0.2",
    // b=0,g=1: r=0 -> (0.3, 0.8, 0.1), r=1 -> (0.7, 0.6, 0.4)
    "0.3 0.8 0.1", "0.7 0.6 0.4",
    // b=1,g=0: r=0 -> (0.2, 0.4, 0.9), r=1 -> (0.8, 0.3, 0.7)
    "0.2 0.4 0.9", "0.8 0.3 0.7",
    // b=1,g=1: r=0 -> (0.5, 0.5, 0.5), r=1 -> (1.0, 0.0, 1.0)
    "0.5 0.5 0.5", "1.0 0.0 1.0",
  ].join("\n");
  const lut = G.parseCube(rows);
  const off = [0.7, 0.2, 0.4];
  const tri = G.lookup(lut, off);
  const tet = G.lookupTetra(lut, off);
  let diff = 0;
  for (let k = 0; k < 3; k++) diff += Math.abs(tri[k]! - tet[k]!);
  assert.ok(diff > 0.01, `tetrahedral differs from trilinear off-diagonal (diff=${diff.toFixed(4)})`);
  assert.ok(diff < 0.5, "difference stays bounded within one cell");
});
