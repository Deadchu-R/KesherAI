import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanOp, EDIT_LIMITS, SceneEdits } from "./scene-edits.js";

const PC = { name: "PC", colour: "#ff6b6b" };
const PHONE = { name: "Phone", colour: "#4dabf7" };

function setup() {
  const clock = { t: 1000 };
  return { clock, e: new SceneEdits(() => clock.t) };
}

test("only the holder's heartbeat keeps a stationary drag alive, and a late beat cannot take it back", () => {
  const { clock, e } = setup();
  e.grab("s", "pc:1", PC, "Crate");
  const expiry = clock.t + EDIT_LIMITS.dragTtlMs;
  clock.t = expiry - 1;
  e.renewDrag("s", "ph:1", "Crate");
  assert.equal(e.locks("s")[0]?.expiresAt, expiry);
  e.renewDrag("s", "pc:1", "Crate");
  clock.t = expiry;
  assert.equal(e.locks("s")[0]?.holder, PC.name);
  e.release("s", "pc:1", ["Crate"]);
  e.renewDrag("s", "pc:1", "Crate");
  assert.deepEqual(e.locks("s"), []);
  e.grab("s", "pc:1", PC, "Crate");
  clock.t += EDIT_LIMITS.dragTtlMs;
  e.renewDrag("s", "pc:1", "Crate");
  assert.deepEqual(e.locks("s"), []);
});

test("last writer wins per property: different properties and objects never fight", () => {
  const { e } = setup();
  e.apply("s", "pc:1", PC, [{ object: "Crate", property: "position", value: [0, 0, 0] }]);
  e.apply("s", "ph:1", PHONE, [{ object: "Crate", property: "rotation", value: [0, 90, 0] }, { object: "Lamp", property: "visible", value: false }]);
  const r = e.apply("s", "ph:1", PHONE, [{ object: "Crate", property: "position", value: [1, 2, 3] }]);
  assert.equal(r.accepted.length, 1);
  const all = e.since("s", 0).edits;
  assert.equal(all.length, 3); // one value per property
  const pos = all.find((x) => x.object === "Crate" && x.property === "position")!;
  assert.deepEqual(pos.value, [1, 2, 3]);
  assert.equal(pos.author, "Phone");
  assert.deepEqual(all.map((x) => x.rev), [...all.map((x) => x.rev)].sort((a, b) => a - b)); // revision order
  assert.deepEqual(e.since("s", r.rev).edits, []);
  assert.deepEqual(e.since("s", r.rev - 1).edits.map((x) => x.property), ["position"]);
  assert.deepEqual(e.since("other", 0).edits, []); // rooms are separate
});

test("a drag holds a soft lock: others clash until release or the timeout", () => {
  const { clock, e } = setup();
  const d = e.apply("s", "pc:1", PC, [{ object: "Crate", property: "position", value: [1, 0, 0] }], true);
  assert.equal(d.accepted.length, 1);
  assert.deepEqual(e.locks("s"), [{ object: "Crate", holder: "PC", colour: "#ff6b6b", expiresAt: 1000 + EDIT_LIMITS.dragTtlMs }]);
  const clash = e.apply("s", "ph:1", PHONE, [{ object: "Crate", property: "position", value: [9, 9, 9] }, { object: "Lamp", property: "position", value: [0, 1, 0] }]);
  assert.deepEqual(clash.clashes, [{ object: "Crate", heldBy: "PC" }]);
  assert.equal(clash.accepted.length, 1); // the other object goes through
  const grab = e.grab("s", "ph:1", PHONE, "Crate");
  assert.equal(grab.ok, false);
  assert.ok(!grab.ok && "heldBy" in grab && grab.heldBy === "PC");
  // The drag stream renews the lock; when it stops, the lock runs out by itself.
  clock.t += EDIT_LIMITS.dragTtlMs - 1;
  e.apply("s", "pc:1", PC, [{ object: "Crate", property: "position", value: [2, 0, 0] }], true);
  clock.t += EDIT_LIMITS.dragTtlMs - 1;
  assert.equal(e.locks("s").length, 1);
  clock.t += 2;
  assert.deepEqual(e.locks("s"), []);
  assert.equal(e.grab("s", "ph:1", PHONE, "Crate").ok, true);
  // Only the holder releases; then the other may write.
  assert.equal(e.release("s", "pc:1"), 0);
  assert.equal(e.release("s", "ph:1", ["Crate"]), 1);
  assert.equal(e.apply("s", "pc:1", PC, [{ object: "Crate", property: "position", value: [3, 0, 0] }]).clashes.length, 0);
});

test("releaseWhere drops a device's locks in every room", () => {
  const { e } = setup();
  e.grab("a", "dev:1", PC, "Crate");
  e.grab("b", "dev:2", PC, "Lamp");
  e.grab("b", "other:1", PHONE, "Door");
  assert.equal(e.releaseWhere("dev:"), 2);
  assert.deepEqual(e.locks("b").map((l) => l.object), ["Door"]);
});

test("writes are checked: bad ids, properties and values are rejected, and the counts are bounded", () => {
  assert.equal(cleanOp({ object: "", property: "position", value: 1 }), undefined);
  assert.equal(cleanOp({ object: "a\nb", property: "position", value: 1 }), undefined);
  assert.equal(cleanOp({ object: "A", property: "1x", value: 1 }), undefined);
  assert.equal(cleanOp({ object: "A", property: "position", value: [1, Number.NaN, 0] }), undefined);
  assert.equal(cleanOp({ object: "A", property: "position", value: { x: 1 } }), undefined);
  assert.deepEqual(cleanOp({ object: "Root/A", property: "light.energy", value: 2 }), { object: "Root/A", property: "light.energy", value: 2 });
  const { e } = setup();
  const many = Array.from({ length: EDIT_LIMITS.opsPerCall + 5 }, (_, i) => ({ object: `o${i}`, property: "visible", value: true }));
  const r = e.apply("s", "pc:1", PC, [...many.slice(0, 1), { object: "x", property: "", value: 1 }, ...many.slice(1)]);
  assert.equal(r.accepted.length, EDIT_LIMITS.opsPerCall - 1);
  assert.equal(r.rejected, 7); // the bad one and the six past the limit
  assert.equal(e.apply("s", "pc:1", PC, "nope").accepted.length, 0);
});
