import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { cleanGroups, clipBaseIn, dropGroup, dropPlace, groupLayers, makeGroup, membersOf, moveLayer, plan, rowsOf, tidy, ungroup } from "../../../plugins/image-editor/ui/layer-groups.js";

/** A plain layer record for the stack tests. */
const L = (name: string, extra: Record<string, unknown> = {}) => ({ name, visible: true, opacity: 1, blend: "source-over", ...extra });
const names = (ls: { name: string }[]) => ls.map((l) => l.name).join(",");

test("groupLayers gathers the members at the topmost one and tidy drops empty groups", () => {
  const layers = [L("a"), L("b"), L("c"), L("d")];
  const r = groupLayers(layers, [], [0, 2], "G");
  assert.equal(names(r.layers), "b,a,c,d");
  assert.deepEqual(membersOf(r.layers, r.group.id), [1, 2]);
  const u = ungroup(r.layers, r.groups, r.group.id);
  assert.equal(u.groups.length, 0);
  assert.ok(u.layers.every((l: { gid?: number }) => l.gid === undefined));
  // a layer pointing at a group that does not exist is freed
  const t = tidy([L("x", { gid: 9 })], []);
  assert.equal(t.layers[0]!.gid, undefined);
});

test("moveLayer drags a layer in and out of a group", () => {
  const layers = [L("a"), L("b"), L("c"), L("d")];
  const g = groupLayers(layers, [], [1, 2], "G");
  // d is loose above the group; drop it on the group's row: it joins at the top
  const dIdx = g.layers.findIndex((l: { name: string }) => l.name === "d");
  const drop = dropPlace(g.layers, dIdx, { kind: "group", gid: g.group.id });
  const m = moveLayer(g.layers, g.groups, dIdx, drop.to, drop.gid);
  assert.equal(m.layers[m.index].gid, g.group.id);
  assert.equal(membersOf(m.layers, g.group.id).length, 3);
  // drag a member below the loose layer a: it leaves the group
  const bIdx = m.layers.findIndex((l: { name: string }) => l.name === "b");
  const aIdx = m.layers.findIndex((l: { name: string }) => l.name === "a");
  const out = dropPlace(m.layers, bIdx, { kind: "layer", index: aIdx, above: false });
  const o = moveLayer(m.layers, m.groups, bIdx, out.to, out.gid);
  assert.equal(o.layers[o.index].gid, undefined);
  assert.equal(membersOf(o.layers, g.group.id).length, 2);
  // emptying a group removes it
  const only = groupLayers([L("p"), L("q")], [], [1], "G");
  const gone = moveLayer(only.layers, only.groups, 1, 0, null);
  assert.equal(gone.groups.length, 0);
});

test("rowsOf lists top first and hides a collapsed group's members", () => {
  const layers = [L("a"), L("b"), L("c")];
  const g = groupLayers(layers, [], [1, 2], "G");
  assert.deepEqual(rowsOf(g.layers, g.groups).map((r: { kind: string }) => r.kind), ["group", "layer", "layer", "layer"]);
  g.groups[0].collapsed = true;
  assert.deepEqual(rowsOf(g.layers, g.groups).map((r: { kind: string }) => r.kind), ["group", "layer"]);
});

test("cleanGroups keeps only plain values", () => {
  const c = cleanGroups([{ id: 2, name: "x".repeat(200), opacity: 7, blend: "evil", collapsed: true }, { id: 2 }, { id: -1 }, null, { id: 3, visible: false, opacity: "no" }]);
  assert.equal(c.length, 2);
  assert.equal(c[0].name.length, 80);
  assert.equal(c[0].opacity, 1);
  assert.equal(c[0].blend, "pass");
  assert.equal(c[1].visible, false);
  assert.deepEqual(cleanGroups("nope"), []);
});

test("a clip never crosses a folder's edge; the first layer of a group is freed", () => {
  const layers = [L("base"), L("in1", { clip: true }), L("in2", { clip: true })];
  const g = groupLayers(layers, [], [1, 2], "G");
  // in1 became the group's first layer: its clip is gone; in2 clips to in1
  assert.equal(g.layers.find((l: { name: string }) => l.name === "in1")!.clip, undefined);
  const i2 = g.layers.findIndex((l: { name: string }) => l.name === "in2");
  assert.equal(g.layers[clipBaseIn(g.layers, i2)].name, "in1");
});

test("plan: pass-through group is inline, isolated group is a step, hidden things are left out", () => {
  const layers = [L("a"), L("b"), L("c"), L("d", { visible: false })];
  const g = groupLayers(layers, [], [1, 2], "G");
  assert.deepEqual(plan(g.layers, g.groups).map((s: { t: string }) => s.t), ["layer", "layer", "layer"]);
  g.groups[0].opacity = 0.5;
  const p = plan(g.layers, g.groups);
  assert.deepEqual(p.map((s: { t: string }) => s.t), ["layer", "group"]);
  assert.equal(p[1].items.length, 2);
  g.groups[0].visible = false;
  assert.equal(plan(g.layers, g.groups).length, 1);
  assert.equal(makeGroup([{ id: 4 }], "n").id, 5);
});

test("plan: a clipped layer follows its base's opacity (a run) and a hidden base hides it", () => {
  const layers = [L("bg"), L("base", { opacity: 0.5 }), L("cl", { clip: true }), L("cl2", { clip: true }), L("top")];
  const p = plan(layers, []);
  assert.deepEqual(p.map((s: { t: string }) => s.t), ["layer", "run", "layer"]);
  assert.deepEqual(p[1].clipped, [2, 3]);
  // a plain base keeps the old in-place path
  const plain = plan([L("base"), L("cl", { clip: true })], []);
  assert.deepEqual(plain.map((s: { t: string }) => s.t), ["layer", "layer"]);
  // a hidden base: its clipped layers go too
  const hidden = plan([L("base", { visible: false }), L("cl", { clip: true }), L("x")], []);
  assert.deepEqual(hidden.map((s: { i: number }) => s.i), [2]);
  // a base with a blend mode and a hidden clipped layer is not a run
  assert.equal(plan([L("b", { blend: "multiply" }), L("c", { clip: true, visible: false })], [])[0].t, "layer");
});

test("moveBlock steps a group past a loose layer or another group; hasBelowInList stays inside the list", async () => {
  // @ts-expect-error plain browser JS, no types
  const { moveBlock, hasBelowInList } = await import("../../../plugins/image-editor/ui/layer-groups.js");
  const layers = [L("a"), L("b"), L("c"), L("d")];
  const g = groupLayers(layers, [], [1, 2], "G"); // a, [b c], d
  const up = moveBlock(g.layers, g.groups, g.group.id, 1);
  assert.equal(up.layers.map((l: { name: string }) => l.name).join(), "a,d,b,c");
  const down = moveBlock(g.layers, g.groups, g.group.id, -1);
  assert.equal(down.layers.map((l: { name: string }) => l.name).join(), "b,c,a,d");
  assert.equal(moveBlock(up.layers, up.groups, g.group.id, 1).moved, false);
  assert.equal(hasBelowInList(g.layers, 1), false, "first layer of the group");
  assert.equal(hasBelowInList(g.layers, 2), true);
  assert.equal(hasBelowInList(g.layers, 3), true, "a loose layer sees the loose layer under the group");
});

test("nested groups: group inside a group, contiguous, with rows and drawing steps per level", async () => {
  // @ts-expect-error plain browser JS, no types
  const G = await import("../../../plugins/image-editor/ui/layer-groups.js");
  const outer = groupLayers([L("a"), L("b"), L("c"), L("d")], [], [1, 2], "Outer"); // a, [b c], d
  const inner = groupLayers(outer.layers, outer.groups, [2], "Inner"); // a, [b [c]], d
  const [o, i] = [outer.group.id, inner.group.id];
  assert.equal(inner.group.parent, o);
  assert.deepEqual(G.pathOf(inner.groups, i), [o, i]);
  assert.deepEqual(membersOf(inner.layers, o, inner.groups), [1, 2]);
  assert.deepEqual(rowsOf(inner.layers, inner.groups).map((r: { depth: number }) => r.depth), [0, 0, 1, 2, 1, 0]);
  inner.groups.find((g: { id: number }) => g.id === o).collapsed = true;
  assert.equal(rowsOf(inner.layers, inner.groups).length, 3);
  assert.equal(G.revealLayer(inner.layers, inner.groups, 2), true);
  // an isolated outer group holds an isolated inner group as its own step
  for (const g of inner.groups) g.opacity = 0.5;
  const p = plan(inner.layers, inner.groups);
  assert.deepEqual(p.map((s: { t: string }) => s.t), ["layer", "group", "layer"]);
  assert.deepEqual(p[1].items.map((s: { t: string }) => s.t), ["layer", "group"]);
  // pass-through inside an isolated group is inline; a hidden outer group hides everything in it
  inner.groups.find((g: { id: number }) => g.id === i).opacity = 1;
  assert.deepEqual(plan(inner.layers, inner.groups)[1].items.map((s: { t: string }) => s.t), ["layer", "layer"]);
  inner.groups.find((g: { id: number }) => g.id === o).visible = false;
  assert.equal(plan(inner.layers, inner.groups).length, 2);
});

test("nested groups: move, wrap, ungroup, delete and leave", async () => {
  // @ts-expect-error plain browser JS, no types
  const G = await import("../../../plugins/image-editor/ui/layer-groups.js");
  const one = groupLayers([L("a"), L("b"), L("c"), L("d")], [], [1], "One"); // a, [b], c, d
  const two = groupLayers(one.layers, one.groups, [3], "Two"); // a, [b], c, [d]
  const [x, y] = [one.group.id, two.group.id];
  const into = G.moveIntoGroup(two.layers, two.groups, y, x); // a, [b [d]], c
  assert.equal(names(into.layers), "a,b,d,c");
  assert.equal(G.canNest(into.groups, x, y), false, "not into its own child");
  assert.equal(G.moveIntoGroup(into.layers, into.groups, x, y).moved, false);
  // inside its parent the child cannot step past the parent's edge
  assert.equal(G.moveBlock(into.layers, into.groups, y, 1).moved, false);
  assert.equal(names(G.moveBlock(into.layers, into.groups, y, -1).layers), "a,d,b,c");
  // the parent moves with its child
  assert.equal(names(G.moveBlock(into.layers, into.groups, x, 1).layers), "a,c,b,d");
  const out = G.moveIntoGroup(into.layers, into.groups, y, null);
  assert.equal(out.groups.find((g: { id: number }) => g.id === y).parent, undefined);
  // leaving from the innermost group lands above the outermost one, in no group
  const again = G.moveIntoGroup(out.layers, out.groups, y, x);
  const d = again.layers.findIndex((l: { name: string }) => l.name === "d");
  assert.equal(G.leavePlace(again.layers, again.groups, d).gid, null);
  const wrap = G.wrapGroup(again.layers, again.groups, y, "Wrap");
  assert.deepEqual(G.pathOf(wrap.groups, y), [x, wrap.group.id, y]);
  const un = ungroup(wrap.layers, wrap.groups, x);
  assert.deepEqual(G.pathOf(un.groups, y), [wrap.group.id, y]);
  assert.equal(un.layers.find((l: { name: string }) => l.name === "b")!.gid, undefined);
  const gone = G.removeGroup(un.layers, un.groups, wrap.group.id);
  assert.equal(names(gone.layers), "a,b,c");
  assert.equal(gone.groups.length, 0);
});

test("nested groups from a file cannot loop or go too deep", () => {
  const loop = cleanGroups([{ id: 1, parent: 2 }, { id: 2, parent: 1 }, { id: 3, parent: 3 }, { id: 4, parent: 99 }]);
  assert.ok(loop.some((g: { parent?: number }) => g.parent === undefined));
  assert.equal(loop[2].parent, undefined);
  assert.equal(loop[3].parent, undefined);
  const chain = cleanGroups(Array.from({ length: 12 }, (_, i) => ({ id: i + 1, ...(i ? { parent: i } : {}) })));
  const depth = (id: number): number => { const g = chain.find((x: { id: number }) => x.id === id); return g.parent ? 1 + depth(g.parent) : 1; };
  assert.ok(chain.every((g: { id: number }) => depth(g.id) <= 8));
});

test("dragging a folder's row: above a layer, into a folder, and never into itself", () => {
  const layers = [{ n: "a" }, { n: "b", gid: 1 }, { n: "c", gid: 1 }, { n: "d" }, { n: "e", gid: 2 }];
  const groups = [{ id: 1 }, { id: 2 }] as { id: number; parent?: number }[];
  const names = (r: { layers: { n: string }[] }) => r.layers.map((l) => l.n).join("");
  const fresh = () => ({ layers: layers.map((l) => ({ ...l })), groups: groups.map((g) => ({ ...g })) });
  let s = fresh();
  assert.equal(names(dropGroup(s.layers, s.groups, 1, { kind: "layer", index: 3, above: true })), "adbce");
  s = fresh();
  assert.equal(names(dropGroup(s.layers, s.groups, 1, { kind: "layer", index: 0, above: false })), "bcade");
  s = fresh();
  const into = dropGroup(s.layers, s.groups, 1, { kind: "group", gid: 2 });
  assert.equal(into.groups.find((g) => g.id === 1)!.parent, 2);
  s = fresh();
  assert.equal(dropGroup(s.layers, s.groups, 1, { kind: "group", gid: 1 }).moved, false);
  assert.equal(dropGroup(s.layers, s.groups, 1, { kind: "layer", index: 2, above: true }).moved, false);
  assert.equal(dropGroup(s.layers, s.groups, 1, { kind: "layer", index: 0, above: true }).moved, false, "where it already is");
});
