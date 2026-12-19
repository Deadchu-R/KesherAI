import { test } from "node:test";
import assert from "node:assert/strict";
import { HeavyGate, LOW_MEMORY } from "./heavy-gate.js";
import { NO_SLOT, SlotArbiter } from "./slot-arbiter.js";

test("SlotArbiter: slot 0 stays the lead's, helpers lease 1..N-1 and give them back", () => {
  const arb = new SlotArbiter({ slots: () => 3 });
  assert.equal(arb.lease(), 1);
  assert.equal(arb.lease(), 2);
  assert.equal(arb.lease(), undefined);
  assert.deepEqual(arb.whyNot(), NO_SLOT.slots);
  arb.release(1);
  assert.equal(arb.lease(), 1);
  assert.deepEqual(arb.leasedSlots(), [1, 2]);
  arb.reset();
  assert.deepEqual(arb.leasedSlots(), []);
});

test("SlotArbiter: no lease with one slot, low free graphics memory, or a heavy job", async () => {
  assert.equal(new SlotArbiter({ slots: () => 1 }).lease(), undefined);
  let free = 512;
  const arb = new SlotArbiter({ slots: () => 4, freeVramMiB: () => free });
  assert.equal(arb.lease(), undefined);
  assert.deepEqual(arb.whyNot(), NO_SLOT.vram);
  free = 4096;
  assert.equal(arb.lease(), 1);
  assert.equal(arb.whyNot(), undefined);

  const gate = new HeavyGate();
  const gated = new SlotArbiter({ slots: () => 4, gate });
  gate.setPressure(LOW_MEMORY);
  assert.equal(gated.lease(), undefined);
  assert.deepEqual(gated.whyNot(), NO_SLOT.heavy);
  gate.setPressure(undefined);
  await gate.run({ en: "build", he: "בנייה" }, () => assert.equal(gated.lease(), undefined));
  assert.equal(gated.lease(), 1);
});

test("SlotArbiter: withSlot gives the slot back also when the job fails", async () => {
  const arb = new SlotArbiter({ slots: () => 2 });
  assert.equal(await arb.withSlot((s) => s), 1);
  await assert.rejects(arb.withSlot(() => Promise.reject(new Error("x"))));
  assert.deepEqual(arb.leasedSlots(), []);
});
