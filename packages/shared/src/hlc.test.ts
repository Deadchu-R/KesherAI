import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { compareHlc, createHlcClock, hlcFromString, hlcToString, type Hlc } from "./hlc.js";

describe("hlc", () => {
  test("now() advances monotonically even when physical time stands still", () => {
    let t = 1_700_000_000_000;
    const clock = createHlcClock(1, () => t);
    const a = clock.now();
    const b = clock.now();
    const c = clock.now();
    assert.equal(a.phys, t);
    assert.equal(b.phys, t);
    assert.equal(c.phys, t);
    assert.equal(a.counter, 0);
    assert.equal(b.counter, 1);
    assert.equal(c.counter, 2);
    assert.ok(compareHlc(a, b) < 0);
    assert.ok(compareHlc(b, c) < 0);
  });

  test("update() merges with a remote clock and preserves causality", () => {
    let tA = 1_700_000_000_000;
    let tB = 1_700_000_000_000;
    const a = createHlcClock(1, () => tA);
    const b = createHlcClock(2, () => tB);

    const a1 = a.now();
    const b1 = b.now();
    // Both devices tick at the same physical time; after merge each must be strictly greater than both inputs.
    const a2 = a.update(b1);
    const b2 = b.update(a1);
    assert.ok(compareHlc(a2, a1) > 0, "a advanced past its own previous event");
    assert.ok(compareHlc(a2, b1) > 0, "a advanced past the remote event it received");
    assert.ok(compareHlc(b2, b1) > 0);
    assert.ok(compareHlc(b2, a1) > 0);
  });

  test("two offline devices converge to the same order after exchanging events", () => {
    let t = 1_700_000_000_000;
    const pc = createHlcClock(1, () => t);
    const phone = createHlcClock(2, () => t);

    const pc1 = pc.now();
    const phone1 = phone.now();
    const pc2 = pc.now();
    const phone2 = phone.now();

    // Cross-merge in opposite orders on each side.
    const pcMerged = [pc.update(phone1), pc.update(phone2)];
    const phoneMerged = [phone.update(pc2), phone.update(pc1)];

    // Deterministic total order: sorting all six timestamps yields the same sequence regardless of merge order.
    const allPc = [pc1, pc2, ...pcMerged].sort(compareHlc);
    const allPhone = [phone1, phone2, ...phoneMerged].sort(compareHlc);
    assert.deepEqual(allPc.map(hlcToString), allPhone.map(hlcToString));
  });

  test("wire format round-trips and rejects bad input", () => {
    const h: Hlc = { phys: 0x01abcdef, counter: 0x0012, deviceId: 0x3456 };
    const s = hlcToString(h);
    assert.equal(s, "01abcdef-0012-3456");
    const back = hlcFromString(s);
    assert.deepEqual(back, h);
    assert.equal(hlcFromString("not-an-hlc"), undefined);
    assert.equal(hlcFromString("01abcdef-0012-345g"), undefined);
    assert.equal(hlcFromString(null), undefined);
  });

  test("deviceId is validated", () => {
    assert.throws(() => createHlcClock(-1), /deviceId/);
    assert.throws(() => createHlcClock(0x10000), /deviceId/);
    assert.ok(createHlcClock(0));
    assert.ok(createHlcClock(0xffff));
  });
});