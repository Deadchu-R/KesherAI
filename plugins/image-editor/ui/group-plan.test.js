import { test } from "node:test";
import assert from "node:assert/strict";
import { boundsNear, cleanBounds, namePrefixOf, nameWords, planGroups } from "./group-plan.js";

/** A made-up layer for the plan tests. */
const L = (id, name, extra = {}) => ({ id, name, ...extra });
const byName = (plan, name) => plan.groups.find((g) => g.name === name);

test("namePrefixOf takes the part before the first separator, and only when it is a real prefix", () => {
  assert.equal(namePrefixOf("hero-1"), "hero");
  assert.equal(namePrefixOf("bg_main"), "bg");
  assert.equal(namePrefixOf("title main"), "title");
  assert.equal(namePrefixOf("a-1"), null, "a one-letter prefix is not a prefix");
  assert.equal(namePrefixOf("hero"), null, "no separator, no prefix");
  assert.equal(namePrefixOf(""), null);
  assert.equal(namePrefixOf(undefined), null);
});

test("nameWords splits on separators, lower-cases and drops short words", () => {
  assert.deepEqual(nameWords("Hero_1 Main"), ["hero", "main"]);
  assert.deepEqual(nameWords("a b c"), []);
  assert.deepEqual(nameWords(""), []);
});

test("cleanBounds keeps only a usable rect", () => {
  assert.deepEqual(cleanBounds({ x: 1, y: 2, w: 3, h: 4 }), { x: 1, y: 2, w: 3, h: 4 });
  assert.equal(cleanBounds({ x: 0, y: 0, w: 0, h: 4 }), null);
  assert.equal(cleanBounds({ x: 0, y: 0, w: 3 }), null);
  assert.equal(cleanBounds(null), null);
});

test("boundsNear: overlap, touching and a gap within near count; a bigger gap does not", () => {
  const a = { x: 0, y: 0, w: 10, h: 10 };
  assert.equal(boundsNear(a, { x: 5, y: 5, w: 10, h: 10 }), true, "overlap");
  assert.equal(boundsNear(a, { x: 10, y: 0, w: 10, h: 10 }), true, "touching");
  assert.equal(boundsNear(a, { x: 18, y: 0, w: 10, h: 10 }), true, "8 px gap is near by default");
  assert.equal(boundsNear(a, { x: 19, y: 0, w: 10, h: 10 }), false, "9 px gap is not");
  assert.equal(boundsNear(a, { x: 19, y: 0, w: 10, h: 10 }, 9), true, "a bigger near reaches it");
});

test("planGroups groups by name prefix first", () => {
  const plan = planGroups([
    L("h1", "hero-1", { type: "picture", bounds: { x: 0, y: 0, w: 10, h: 10 } }),
    L("h2", "hero-2", { type: "picture", bounds: { x: 500, y: 500, w: 10, h: 10 } }),
    L("solo", "solo", { type: "shape" }),
  ]);
  assert.deepEqual(byName(plan, "hero")?.members, ["h1", "h2"]);
  assert.equal(byName(plan, "hero")?.reason, "prefix");
  assert.deepEqual(plan.ungrouped, ["solo"]);
});

test("planGroups groups by a shared word when there is no prefix", () => {
  const plan = planGroups([
    L("t1", "main title", { type: "text" }),
    L("t2", "sub title", { type: "text" }),
    L("other", "other text", { type: "text" }),
  ]);
  assert.deepEqual(byName(plan, "title")?.members, ["t1", "t2"]);
  assert.equal(byName(plan, "title")?.reason, "shared-word");
  assert.deepEqual(plan.ungrouped, ["other"]);
});

test("planGroups groups overlapping or nearby bounds, and chains through a middle layer", () => {
  const plan = planGroups([
    L("a", "a", { bounds: { x: 0, y: 0, w: 10, h: 10 } }),
    L("b", "b", { bounds: { x: 15, y: 0, w: 10, h: 10 } }), // near a
    L("c", "c", { bounds: { x: 30, y: 0, w: 10, h: 10 } }), // near b, far from a
    L("far", "far", { bounds: { x: 500, y: 500, w: 10, h: 10 } }),
  ]);
  const g = plan.groups.find((x) => x.reason === "bounds");
  assert.deepEqual(g?.members, ["a", "b", "c"]);
  assert.deepEqual(plan.ungrouped, ["far"]);
});

test("planGroups groups by type when nothing else fits", () => {
  const plan = planGroups([
    L("t1", "one", { type: "text" }),
    L("t2", "two", { type: "text" }),
    L("s1", "three", { type: "shape" }),
    L("p1", "four", { type: "picture" }),
  ]);
  assert.deepEqual(byName(plan, "Text layers")?.members, ["t1", "t2"]);
  assert.equal(byName(plan, "Text layers")?.reason, "type");
  assert.deepEqual(plan.ungrouped, ["s1", "p1"], "a lone type does not make a group");
});

test("planGroups: a layer lands in at most one group, and the input is not changed", () => {
  const layers = [
    L("h1", "hero-1", { type: "picture", bounds: { x: 0, y: 0, w: 10, h: 10 } }),
    L("h2", "hero-2", { type: "picture", bounds: { x: 5, y: 5, w: 10, h: 10 } }),
    L("t1", "title main", { type: "text", bounds: { x: 0, y: 0, w: 10, h: 10 } }),
    L("t2", "title sub", { type: "text", bounds: { x: 500, y: 500, w: 10, h: 10 } }),
    L("x", "x", { type: "shape" }),
  ];
  const before = JSON.stringify(layers);
  const plan = planGroups(layers);
  const seen = plan.groups.flatMap((g) => g.members);
  assert.equal(new Set(seen).size, seen.length, "no layer in two groups");
  assert.deepEqual([...seen, ...plan.ungrouped].sort(), layers.map((l) => l.id).sort(), "every layer is accounted for");
  assert.equal(JSON.stringify(layers), before, "pure: the input is untouched");
});

test("planGroups handles an empty list and layers without a usable id", () => {
  assert.deepEqual(planGroups([]), { groups: [], ungrouped: [] });
  assert.deepEqual(planGroups([{ name: "no id" }, null]), { groups: [], ungrouped: [] });
});
