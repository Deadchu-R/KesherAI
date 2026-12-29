import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { arrangePoints, baseName, checkLevel, describeLevel, footprint, groundHeight, largestFreeRect, MAX_COPIES, PATTERNS, seededRandom, type ArrangeOptions, type Box, type LevelObject } from "./level-design.js";

const obj = (name: string, x: number, z: number, o: Partial<LevelObject> = {}): LevelObject => ({ id: name, name, type: "Cube", pos: [x, 0.5, z], size: [1, 1, 1], yaw: 0, solid: true, movable: true, ...o });
const floor = (): LevelObject => obj("Floor", 0, 0, { size: [40, 0.2, 40], pos: [0, -0.1, 0], ground: true });
const box = (a: number, b: number, c: number, d: number): Box => ({ min: [a, b], max: [c, d] });

type Case = { fn: string; in: unknown; out: unknown };
const cases: Case[] = [];

cases.push({ fn: "patterns", in: null, out: { patterns: [...PATTERNS], max: MAX_COPIES } });

for (const [seed, n] of [[1, 5], [0, 3], [42, 8], [-5, 4], [3.7, 3], [4294967297, 3], [123456789, 6], [2147483648, 3]] as const) {
  const r = seededRandom(seed);
  cases.push({ fn: "seededRandom", in: { seed, n }, out: Array.from({ length: n }, () => r()) });
}

for (const o of [
  obj("a", 1, 2), obj("b", 0, 0, { yaw: 90, size: [4, 1, 2] }), obj("c", -3, 4, { yaw: 45, size: [2, 1, 6] }),
  obj("d", 0, 0, { yaw: 30, size: [3, 1, 1] }), obj("e", 5, 5, { yaw: -45 }), obj("f", 0, 0, { yaw: 180, size: [2, 1, 5] }), obj("g", 0, 0, { yaw: 360, size: [0, 0, 0] }),
]) cases.push({ fn: "footprint", in: o, out: footprint(o) });

const hill = obj("Hill", 10, 0, { ground: true, size: [10, 4, 10], pos: [10, 0, 0] });
const groundSets: Array<{ objects: LevelObject[]; skip?: string[]; points: Array<[number, number]> }> = [
  { objects: [floor(), hill], points: [[0, 0], [10, 0], [5, 0], [4.9, 0], [100, 100], [-20, 20], [20.0001, 0]] },
  { objects: [floor(), hill], skip: ["Hill"], points: [[10, 0], [0, 0]] },
  { objects: [floor(), hill], skip: ["Floor", "Hill"], points: [[0, 0]] },
  { objects: [obj("Crate", 0, 0)], points: [[0, 0]] },
  { objects: [], points: [[0, 0]] },
];
for (const g of groundSets) {
  const f = groundHeight(g.objects, g.skip ? new Set(g.skip) : undefined);
  cases.push({ fn: "groundHeight", in: g, out: g.points.map(([x, z]) => f(x, z) ?? null) });
}

type Opts = Omit<ArrangeOptions, "ground"> & { groundObjects?: LevelObject[] };
const arrange = (o: Opts) => {
  const { groundObjects, ...rest } = o;
  const out = arrangePoints(groundObjects ? { ...rest, ground: groundHeight(groundObjects) } : rest);
  cases.push({ fn: "arrangePoints", in: o, out });
};
const B = box(0, 0, 8, 8);
arrange({ pattern: "line", count: 5, size: [1, 1], from: [0, 0], to: [8, 0] });
arrange({ pattern: "line", count: 10, size: [1, 1], from: [0, 0], to: [4, 0], spacing: 2 });
arrange({ pattern: "line", count: 1, size: [1, 1], from: [0, 0], to: [4, 4] });
arrange({ pattern: "line", count: 4, size: [2, 1] });
arrange({ pattern: "line", count: 3, size: [1, 1], from: [1, 1], spacing: 2.5 });
arrange({ pattern: "line", count: 4, size: [1, 1], from: [0, 0], to: [0, 0], spacing: 1 });
arrange({ pattern: "line", count: 6, size: [1, 1], from: [0, 0], to: [3, 4], spacing: 1 });
arrange({ pattern: "line", count: 6, size: [1, 1], center: [2, 2], bounds: B });
arrange({ pattern: "line", count: 3, size: [1, 1], from: [0, 0], to: [10, 3], bounds: box(0, 0, 8, 8) });
arrange({ pattern: "grid", count: 6, size: [1, 1], columns: 3, spacing: 3, center: [0, 0] });
arrange({ pattern: "grid", count: 9, size: [1, 1], spacing: 5, bounds: box(0, 0, 8, 8) });
arrange({ pattern: "grid", count: 100, size: [2, 2], bounds: box(0, 0, 6, 6) });
arrange({ pattern: "grid", count: 7, size: [1, 2] });
arrange({ pattern: "grid", count: 5, size: [1, 1], columns: 9 });
arrange({ pattern: "grid", count: 5, size: [1, 1], columns: 0 });
arrange({ pattern: "grid", count: 12, size: [1, 1], columns: 4, bounds: box(-5, -5, 5, 20), spacing: 2 });
arrange({ pattern: "grid", count: 8, size: [1, 1], columns: 1, bounds: box(0, 0, 3, 6) });
arrange({ pattern: "circle", count: 4, size: [1, 1], radius: 50, bounds: box(-10, -10, 10, 10), center: [0, 0] });
arrange({ pattern: "circle", count: 4, size: [1, 1], radius: 5, center: [0, 0] });
arrange({ pattern: "circle", count: 7, size: [2, 1], startAngle: 30, center: [3, -2] });
arrange({ pattern: "circle", count: 5, size: [1, 1], bounds: box(0, 0, 6, 6), spacing: 4, startAngle: 90 });
arrange({ pattern: "circle", count: 3, size: [10, 10], bounds: box(0, 0, 5, 5) });
arrange({ pattern: "scatter", count: 12, size: [1, 1], spacing: 3, bounds: box(0, 0, 30, 30), avoid: [box(10, 10, 20, 20)], seed: 7 });
arrange({ pattern: "scatter", count: 5, size: [1, 1] });
arrange({ pattern: "scatter", count: 50, size: [1, 1], spacing: 5, bounds: box(0, 0, 10, 10), seed: 3 });
arrange({ pattern: "scatter", count: 4, size: [4, 4], bounds: box(0, 0, 3, 3) });
arrange({ pattern: "scatter", count: 6, size: [1, 1], center: [5, 5], seed: -9, yawJitter: 20, scaleJitter: 0.3, posJitter: 4 });
arrange({ pattern: "line", count: 5, size: [1, 1], posJitter: 0.4, yawJitter: 15, scaleJitter: 0.2, yaw: 10, seed: 99 });
arrange({ pattern: "grid", count: 9, size: [1, 1], posJitter: 0.25, scaleJitter: 5, seed: 5 });
arrange({ pattern: "line", count: 3, size: [1, 1], posJitter: 2, bounds: box(0, -1, 4, 1), center: [2, 0], seed: 11 });
arrange({ pattern: "grid", count: 4, size: [2, 2], spacing: 3, center: [0, 0], groundObjects: [floor(), hill], lift: 0.5, y: 7 });
arrange({ pattern: "grid", count: 4, size: [2, 2], spacing: 12, center: [10, 0], groundObjects: [hill], y: 7 });
arrange({ pattern: "circle", count: 3, size: [1, 1], radius: 30, center: [0, 0], groundObjects: [floor()] });
arrange({ pattern: "line", count: 3, size: [1, 1], y: 2.5 });
arrange({ pattern: "line", count: 0, size: [1, 1] });
arrange({ pattern: "line", count: 2.5, size: [1, 1] });
arrange({ pattern: "line", count: 1000, size: [0.1, 0.1] });
arrange({ pattern: "line", count: -4, size: [1, 1] });
arrange({ pattern: "grid", count: 3, size: [0, 0], spacing: -1 });

const floorBox = floor();
const levels: Array<{ objects: LevelObject[]; options?: { bounds?: Box; tolerance?: number; minOverlap?: number } }> = [
  { objects: [floorBox, obj("A", 0, 0), obj("B", 0.5, 0.5), obj("C", 5, 5), obj("Far", 30, 0), obj("Float", 8, 8, { pos: [8, 3, 8] })] },
  { objects: [floorBox, obj("Parent", 0, 0), obj("Child", 0, 0, { parent: "Parent" }), obj("Other", 0.2, 0.1, { parent: "Parent" })] },
  { objects: [obj("A", 0, 0), obj("B", 0.97, 0), obj("C", 0, 0.9, { pos: [0, 5, 0.9] }), obj("L", 3, 3, { solid: false })] },
  { objects: [obj("A", 0, 0), obj("B", 3, 0)], options: { bounds: box(-1, -1, 2, 1), tolerance: 0.1 } },
  { objects: [floorBox, obj("Low", 1, 1, { pos: [1, 0.1, 1], size: [1, 1, 1] }), obj("Base", 3, 3, { pos: [3, 0, 3] }), obj("Up", 5, 5, { pos: [5, 1.5, 5] })], options: { tolerance: 0.05 } },
  { objects: [obj("X", 0, 0, { yaw: 45, size: [4, 1, 1] }), obj("Y", 1, 1, { yaw: 45, size: [4, 1, 1] }), obj("Z", 1, 1, { size: [2, 1, 2] })], options: { minOverlap: 0.5 } },
  { objects: [] },
  { objects: [floorBox] },
  { objects: [floorBox, obj("סלע", 3, 3), obj("סלע (2)", 3.2, 3.1), obj("עץ", 50, 0)] },
  { objects: [hill, floorBox, obj("OnHill", 10, 0, { pos: [10, 2.5, 0] })] },
];
for (const l of levels) cases.push({ fn: "checkLevel", in: l, out: checkLevel(l.objects, l.options) });

for (const name of ["Crate (3)", "Crate_12", "Crate.004", "Crate", "12", "(5)", "Crate - 7", "Crate 1 2", "", "Tree3", "Tree_", "עץ (4)", "עץ_12", "a b", "A (x)", "Crate (3", "Crate 3)", "x-.1", "  7"]) cases.push({ fn: "baseName", in: name, out: baseName(name) });

const rects: Array<{ objects: LevelObject[]; bounds: Box; cell?: number }> = [
  { objects: [], bounds: box(0, 0, 10, 10) },
  { objects: [obj("A", 5, 5, { size: [10, 1, 2] })], bounds: box(0, 0, 10, 10) },
  { objects: [obj("A", 2, 2, { size: [4, 1, 4] }), obj("B", 8, 8, { size: [4, 1, 4] })], bounds: box(0, 0, 10, 10), cell: 1 },
  { objects: [obj("A", 5, 5, { size: [20, 1, 20] })], bounds: box(0, 0, 10, 10) },
  { objects: [floorBox, obj("Gone", 100, 100), obj("L", 5, 5, { solid: false })], bounds: box(-5, -5, 7, 3) },
  { objects: [obj("A", 3, 3, { yaw: 45, size: [3, 1, 1] })], bounds: box(0, 0, 100, 20) },
  { objects: [], bounds: box(0, 0, 0, 5) },
  { objects: [], bounds: box(0, 0, 3, 3), cell: 2 },
];
for (const r of rects) cases.push({ fn: "largestFreeRect", in: r, out: largestFreeRect(r.objects, r.bounds, r.cell) ?? null });

const yard = [floorBox, obj("Crate (1)", -10, -10), obj("Crate (2)", -9, -10), obj("Crate_3", -10, -9), obj("Tree", 0, 0, { type: "Tree", size: [2, 6, 2], pos: [0, 3, 0] }), obj("Tree.001", 10, 10, { type: "Tree" }), obj("Lamp", 5, -5, { type: "Light", solid: false }), obj("barrel", 10, -10), obj("Barrel", 0, 10), obj("עץ", -10, 10), obj("עץ 2", 10, 0)];
const describes: Array<{ objects: LevelObject[]; title: string; filter?: string }> = [
  { objects: yard, title: "Unity, Yard" },
  { objects: yard, title: "Unity, Yard", filter: "  CRATE " },
  { objects: yard, title: "Unreal, Yard", filter: "light" },
  { objects: yard, title: "x", filter: "nothing-here" },
  { objects: yard, title: "x", filter: "   " },
  { objects: [], title: "Empty" },
  { objects: [obj("Solo", 4, 4)], title: "One" },
  { objects: [obj("Solo", 4, 4), obj("Solo (2)", 4, 4)], title: "Same spot" },
  { objects: [obj("Cam", 0, 0, { type: "Camera", solid: false }), obj("Lamp", 1, 1, { type: "Light", solid: false })], title: "No solids" },
  { objects: [obj("a", 0, 0, { type: "T1" }), obj("b", 20, 20, { type: "T2" }), ...Array.from({ length: 14 }, (_, i) => obj(`Kind${String.fromCharCode(97 + i)}`, i, i, { type: `Type${String.fromCharCode(97 + i)}` }))], title: "Many types" },
  { objects: [obj("Wall", 0, 0, { size: [10, 3, 0.2], pos: [0, 1.5, 0] }), obj("Wall2", 0, 5, { size: [10, 3, 0.2], pos: [0, 1.5, 5] })], title: "Thin" },
  { objects: [obj("Wide", 0, 0, { size: [12, 1, 12] }), obj("hi", 5, 5), obj("Hi", 4, 4), obj("HI", 3, 3), obj("_x", 0, 0), obj("1y", 1, 1)], title: "Order" },
];
for (const d of describes) cases.push({ fn: "describeLevel", in: d, out: describeLevel(d.objects, { title: d.title, ...(d.filter !== undefined ? { filter: d.filter } : {}) }) });

test("level design: the cases match the fixture the Rust tests read", () => {
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("level_design", cases);
  const golden = readGolden("level_design");
  assert.equal(golden.length, cases.length);
  golden.forEach((g, i) => assert.equal(JSON.stringify(g), JSON.stringify(cases[i]), `case ${i}`));
});
