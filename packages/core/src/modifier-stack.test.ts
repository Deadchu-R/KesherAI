import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error: a plain browser module (no types), shared by the 3D editor's page and this test
import { LIMITS, addModifier, moveModifier, planStack, removeModifier, restoreStack, serializeStack, subdivStep, toggleModifier, updateModifier } from "../../../plugins/model-editor/ui/modifier-stack.js";

type M = { kind: string; on: boolean; axis?: string; count?: number; gap?: number };
const size = { x: 2, y: 1, z: 1 };

test("add, remove, move and toggle return new stacks and leave the old one alone", () => {
  const a: M[] = addModifier(addModifier([], "mirror"), "array");
  assert.deepEqual(a.map((m) => m.kind), ["mirror", "array"]);
  assert.equal(addModifier(a, "bogus"), a);
  assert.deepEqual(moveModifier(a, 0, 1).map((m: M) => m.kind), ["array", "mirror"]);
  assert.equal(moveModifier(a, 0, 0), a);
  assert.equal(moveModifier(a, 5, 0), a);
  assert.deepEqual(moveModifier(a, 1, -9).map((m: M) => m.kind), ["array", "mirror"]);
  assert.equal(toggleModifier(a, 0)[0].on, false);
  assert.equal(a[0].on, true);
  assert.deepEqual(removeModifier(a, 0).map((m: M) => m.kind), ["array"]);
});

test("mirror flips each copy about the centre plane; array steps by size plus gap", () => {
  const mirror = planStack([{ kind: "mirror", on: true, axis: "x" }], size).copies;
  assert.deepEqual(mirror, [{ pos: [0, 0, 0], scale: [-1, 1, 1] }]);
  const arr = planStack([{ kind: "array", on: true, axis: "x", count: 3, gap: 1 }], size).copies;
  assert.deepEqual(arr.map((c: { pos: number[] }) => c.pos[0]), [3, 6]);
});

test("order matters: array then mirror is not mirror then array", () => {
  const am = planStack([{ kind: "array", on: true, axis: "x", count: 2, gap: 0 }, { kind: "mirror", on: true, axis: "x" }], size).copies;
  const ma = planStack([{ kind: "mirror", on: true, axis: "x" }, { kind: "array", on: true, axis: "x", count: 2, gap: 0 }], size).copies;
  assert.equal(am.length, 3);
  assert.equal(ma.length, 3);
  assert.deepEqual(am.map((c: { pos: number[] }) => c.pos[0]).sort((a: number, b: number) => a - b), [-2, 0, 2]);
  assert.deepEqual(ma.map((c: { pos: number[] }) => c.pos[0]).sort((a: number, b: number) => a - b), [0, 2, 2]);
});

test("an off modifier makes nothing; smooth makes no copies but is reported", () => {
  assert.equal(planStack([{ kind: "mirror", on: false, axis: "x" }], size).copies.length, 0);
  const s = planStack([{ kind: "smooth", on: true }], size);
  assert.deepEqual([s.copies.length, s.smooth], [0, true]);
  assert.equal(planStack([{ kind: "smooth", on: false }], size).smooth, false);
});

test("stacked arrays stop at the copy limit", () => {
  const big = Array.from({ length: 4 }, () => ({ kind: "array", on: true, axis: "x", count: 50, gap: 0 }));
  assert.ok(planStack(big, size).copies.length < LIMITS.copies);
});

test("serialize and restore round-trip; untrusted data is cleaned", () => {
  const s: M[] = updateModifier(addModifier(addModifier([], "array"), "smooth"), 0, { count: 5, axis: "z" });
  assert.deepEqual(restoreStack(serializeStack(s)), s);
  assert.deepEqual(restoreStack("not json"), []);
  assert.deepEqual(restoreStack({ kind: "mirror" }), []);
  const dirty = restoreStack([null, 3, { kind: "evil" }, { kind: "array", axis: "w", count: 9999, gap: "x", on: false, extra: 1 }]);
  assert.deepEqual(dirty, [{ kind: "array", on: false, axis: "x", count: 50, gap: 0.05 }]);
  assert.equal(restoreStack(Array.from({ length: 40 }, () => ({ kind: "mirror" }))).length, LIMITS.stack);
});

test("the chat reply becomes a cleaned stack; a reply without one is undefined", async () => {
  // @ts-expect-error: plain browser module
  const { modifierChatMessages, parseModifierReply } = await import("../../../plugins/model-editor/ui/modifier-stack.js");
  const got = parseModifierReply('Sure: {"stack":[{"kind":"mirror","axis":"y"},{"kind":"nope"}]}');
  assert.deepEqual(got, [{ kind: "mirror", on: true, axis: "y" }]);
  assert.equal(parseModifierReply("no json"), undefined);
  assert.equal(parseModifierReply('{"x":1}'), undefined);
  assert.match(modifierChatMessages([], "mirror it")[1].content, /mirror it/);
});

test("scale multiplies copies and the object, in stack order, with factors kept in range", () => {
  const s = addModifier(addModifier([], "mirror"), "scale");
  const scaled = updateModifier(s, 1, { factor: [2, 0.5, 1000] });
  assert.deepEqual((scaled[1] as { factor: number[] }).factor, [2, 0.5, 100]);
  const p = planStack(updateModifier(s, 1, { factor: [2, 2, 2] }), size);
  assert.deepEqual(p.scale, [2, 2, 2]);
  assert.deepEqual(p.copies[0].scale, [-2, 2, 2]); // the mirror made before the scale is scaled too
  const arr = planStack([{ kind: "scale", on: true, factor: [2, 1, 1] }, { kind: "array", on: true, axis: "x", count: 2, gap: 0 }], size);
  assert.deepEqual(arr.copies[0].pos, [4, 0, 0]); // an array after a scale steps by the scaled size
  assert.deepEqual(planStack([{ kind: "scale", on: false, factor: [3, 3, 3] }], size).scale, [1, 1, 1]);
  assert.deepEqual(restoreStack([{ kind: "scale", factor: "x" }]), [{ kind: "scale", on: true, factor: [1, 1, 1] }]);
});

test("subdivision modifier: levels are cleaned, added up, capped, and never make copies", () => {
  const m = addModifier([], "subdiv");
  assert.deepEqual(m, [{ kind: "subdiv", on: true, levels: 1 }]);
  assert.equal(restoreStack([{ kind: "subdiv", levels: 9 }])[0].levels, LIMITS.levels[1]);
  assert.equal(restoreStack([{ kind: "subdiv", levels: "x" }])[0].levels, 1);
  assert.equal(restoreStack([{ kind: "subdiv", levels: 0 }])[0].levels, LIMITS.levels[0]);
  assert.equal(updateModifier(m, 0, { levels: 2 })[0].levels, 2);
  const two = [{ kind: "subdiv", on: true, levels: 2 }, { kind: "subdiv", on: true, levels: 2 }, { kind: "subdiv", on: false, levels: 1 }];
  const plan = planStack(two, size);
  assert.equal(plan.subdiv, 3);
  assert.equal(plan.copies.length, 0);
  assert.equal(planStack([{ kind: "mirror", on: true, axis: "x" }], size).subdiv, 0);
  // with a mirror the copies are still made, and the rounding is the object's own
  assert.equal(planStack([{ kind: "subdiv", on: true, levels: 1 }, { kind: "mirror", on: true, axis: "x" }], size).copies.length, 1);
});

test("subdivStep: from the first shape when it is kept, only forwards when the file came rounded", () => {
  assert.equal(subdivStep({ base: true, levels: 0 }, 0), null);
  assert.deepEqual(subdivStep({ base: true, levels: 2 }, 1), { from: "base", levels: 1 });
  assert.deepEqual(subdivStep({ base: true, levels: 2 }, 0), { from: "base", levels: 0 });
  assert.equal(subdivStep({ base: false, levels: 2 }, 2), null);
  assert.deepEqual(subdivStep({ base: false, levels: 1 }, 3), { from: "current", levels: 2 });
  assert.equal(subdivStep({ base: false, levels: 2 }, 1), null);
  assert.deepEqual(subdivStep({ base: true, levels: 0 }, 99), { from: "base", levels: LIMITS.levels[1] });
});

test("solidify: a thickness share and a side, cleaned, added up in the plan and never a copy", () => {
  let st = addModifier([], "solidify");
  assert.deepEqual(st[0], { kind: "solidify", on: true, thickness: 0.02, outward: false });
  assert.equal(planStack(st, { x: 1, y: 1, z: 1 }).copies.length, 0);
  assert.deepEqual(planStack(st, { x: 1, y: 1, z: 1 }).solid, { share: 0.02, outward: false });
  st = updateModifier(st, 0, { thickness: 9, outward: true });
  assert.deepEqual(st[0], { kind: "solidify", on: true, thickness: LIMITS.thickness[1], outward: true });
  st = [...st, ...addModifier([], "solidify")];
  assert.deepEqual(planStack(st, { x: 1, y: 1, z: 1 }).solid, { share: LIMITS.thickness[1], outward: false }, "capped; the last one's side");
  assert.equal(planStack([], { x: 1, y: 1, z: 1 }).solid, null);
  assert.equal(planStack(toggleModifier(addModifier([], "solidify"), 0, false), { x: 1, y: 1, z: 1 }).solid, null);
  assert.deepEqual(restoreStack([{ kind: "solidify", thickness: "x", outward: "yes" }]), [{ kind: "solidify", on: true, thickness: 0.02, outward: false }]);
});
