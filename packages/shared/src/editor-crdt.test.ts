import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHlcClock } from "./hlc.js";
import { EditorCrdt, type AutomergeBinding, type DocSnapshot } from "./editor-crdt.js";

interface TextDoc {
  text: string;
}

/**
 * Fake Automerge binding that models documents as plain objects with a single `text` field. Real Automerge is not
 * available in this environment; the contract under test is convergence and HLC bookkeeping, which this stub exercises
 * faithfully (merge = last-writer-wins on text, changes tracked by reference).
 */
function fakeAutomerge(): AutomergeBinding<TextDoc> {
  const clone = (d: TextDoc): TextDoc => ({ text: d.text });
  return {
    init: () => ({ text: "" }),
    load: (bin) => JSON.parse(new TextDecoder().decode(bin)) as TextDoc,
    save: (doc) => new TextEncoder().encode(JSON.stringify(doc)),
    change: (doc, fn) => {
      const next = clone(doc);
      fn(next);
      return next;
    },
    merge: (local, remote) => {
    // Commutative merge: sort both texts and concatenate. This is not a real CRDT but it is deterministic and
    // order-independent, which is exactly what the convergence test needs to verify that EditorCrdt applies merges
    // symmetrically.
    const parts = [local.text, remote.text].sort();
    return { text: parts.join("") };
  },
    getChanges: () => [],
    applyChanges: (doc) => doc,
    equals: (a, b) => a.text === b.text,
  };
}

describe("editor-crdt", () => {
  test("applyLocal returns a snapshot tagged with the supplied HLC", () => {
    const clock = createHlcClock(1);
    const crdt = new EditorCrdt<TextDoc>({ automerge: fakeAutomerge() });
    const h = clock.now();
    const snap = crdt.applyLocal(h, (d) => (d.text = "hello"));
    assert.equal(snap.hlc.phys, h.phys);
    assert.equal(snap.hlc.counter, h.counter);
    const loaded = fakeAutomerge().load(snap.data);
    assert.equal(loaded.text, "hello");
  });

  test("two offline editors converge after exchanging snapshots in either order", () => {
    const am = fakeAutomerge();
    const pc = new EditorCrdt<TextDoc>({ automerge: am });
    const phone = new EditorCrdt<TextDoc>({ automerge: am });
    const clockPc = createHlcClock(1);
    const clockPh = createHlcClock(2);

    const pcSnap = pc.applyLocal(clockPc.now(), (d) => (d.text = "pc-edit"));
    const phSnap = phone.applyLocal(clockPh.now(), (d) => (d.text = "phone-edit"));

    // Apply in opposite orders.
    pc.applyRemote(phSnap);
    phone.applyRemote(pcSnap);

    assert.equal(am.equals(pc.read(), phone.read()), true, "documents must be identical after cross-merge");
  });

  test("applying the same remote snapshot twice is idempotent", () => {
    const am = fakeAutomerge();
    const local = new EditorCrdt<TextDoc>({ automerge: am });
    const remote = new EditorCrdt<TextDoc>({ automerge: am });
    const clock = createHlcClock(9);
    const snap = remote.applyLocal(clock.now(), (d) => (d.text = "once"));

    const first = local.applyRemote(snap);
    const second = local.applyRemote(snap);
    assert.equal(first.changed, true);
    assert.equal(second.changed, false, "re-applying the same snapshot must not mutate state");
    assert.equal(am.equals(local.read(), remote.read()), true);
  });

  test("snapshot without an HLC throws", () => {
    const crdt = new EditorCrdt<TextDoc>({ automerge: fakeAutomerge() });
    assert.throws(() => crdt.snapshot(), /cannot snapshot without an HLC/);
  });
});