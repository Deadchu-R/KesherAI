import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { LeaseStore, parseCheckpoint, serializeCheckpoint } from "./orchestrator-lease.js";

const cp = (op_id: string) => ({ op_id, completed_steps: ["a"], touched_files: ["x.ts"] });

describe("LeaseStore", () => {
  test("owner writes; a stale epoch is rejected after takeover", () => {
    const s = new LeaseStore();
    const l1 = s.acquire("A");
    assert.equal(s.write("A", l1.owner_epoch, cp("op1")).ok, true);
    const l2 = s.acquire("B");
    assert.equal(l2.owner_epoch, 2);
    assert.deepEqual(s.write("A", l1.owner_epoch, cp("op2")), { ok: false, reason: "stale_epoch" });
    assert.equal(s.latest()!.op_id, "op1");
  });
  test("a concurrent writer with the current epoch but another id is rejected", () => {
    const s = new LeaseStore();
    const l = s.acquire("A");
    assert.deepEqual(s.write("B", l.owner_epoch, cp("op1")), { ok: false, reason: "not_owner" });
  });
  test("no lease, bad shape, and retried op_id", () => {
    const s = new LeaseStore();
    assert.equal(s.write("A", 1, cp("o")).ok, false);
    const l = s.acquire("A");
    assert.deepEqual(s.write("A", l.owner_epoch, cp("")), { ok: false, reason: "invalid" });
    s.write("A", l.owner_epoch, cp("o"));
    const again = s.write("A", l.owner_epoch, { op_id: "o", completed_steps: ["a", "b"], touched_files: [] });
    assert.equal(again.ok && again.checkpoint.completed_steps.length, 1);
  });
});

describe("checkpoint schema", () => {
  test("round-trips", () => {
    const c = { owner_epoch: 3, ...cp("op") };
    assert.deepEqual(parseCheckpoint(serializeCheckpoint(c)), c);
  });
  test("rejects wrong shapes", () => {
    const bad = [
      "{}",
      JSON.stringify({ owner_epoch: 0, op_id: "a", completed_steps: [], touched_files: [] }),
      JSON.stringify({ owner_epoch: 1, op_id: "a", completed_steps: [1], touched_files: [] }),
    ];
    for (const b of bad) assert.throws(() => parseCheckpoint(b));
  });
});
