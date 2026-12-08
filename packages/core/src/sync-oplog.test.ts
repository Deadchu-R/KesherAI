import { strict as assert } from "node:assert";
import { test } from "node:test";
import { SyncOplog, quantizeBit512 } from "./sync-oplog.js";

const VEC = (s: number) => Array.from({ length: 512 }, (_, i) => (i % 7 === s ? 0.5 : -0.5));

function bitAt(bytes: Uint8Array, i: number): number {
  return (bytes[i >> 3]! >> (i & 7)) & 1;
}

test("quantizeBit512 packs the sign of each dimension into 64 bytes", () => {
  const v = quantizeBit512(VEC(0));
  assert.equal(v.length, 64);
  assert.equal(bitAt(v, 0), 1);
  assert.equal(bitAt(v, 7), 1);
  assert.equal(bitAt(v, 1), 0);
});

test("oplog: append, head, delta cursor paging and kind filter", () => {
  const o = new SyncOplog(":memory:", () => 1_000);
  assert.equal(o.head(), 0);
  const s1 = o.append("a", "insert", "prose", "hello", VEC(0));
  o.append("b", "insert", "code", "const x = 1", VEC(1));
  o.append("a", "update", "prose", "hello world", VEC(0));
  o.append("c", "delete", "image", "gone");
  assert.equal(o.head(), 4);

  const first = o.delta({ since: 0, limit: 2 });
  assert.equal(first.rows.length, 2);
  assert.equal(first.more, true);
  assert.equal(first.upto, 2);

  const second = o.delta({ since: first.upto, limit: 2 });
  assert.equal(second.rows.length, 2);
  assert.equal(second.more, false);
  assert.equal(second.upto, 4);

  // Row fields: hex vector of 128 hex chars (64 bytes) for live rows, empty text on delete.
  const ins = first.rows[0]!;
  assert.equal(ins.item_id, "a");
  assert.equal(ins.op, "insert");
  assert.equal(ins.vector_hex.length, 128);
  const del = second.rows[1]!;
  assert.equal(del.op, "delete");
  assert.equal(del.text, "");

  const code = o.delta({ kind: "code" });
  assert.equal(code.rows.length, 1);
  assert.equal(code.rows[0]!.item_id, "b");

  // Empty cursor beyond head returns nothing.
  const none = o.delta({ since: 4 });
  assert.equal(none.rows.length, 0);
  assert.equal(none.more, false);
});
