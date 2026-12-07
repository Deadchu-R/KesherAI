import { test } from "node:test";
import assert from "node:assert/strict";
import { constants } from "node:os";
import { PriorityHold, type PriorityOs } from "./priority-hold.js";

const LOW = constants.priority.PRIORITY_BELOW_NORMAL;

/** A fake OS: priorities per pid; a missing pid has ended. */
function fakeOs(start: Record<number, number>): PriorityOs & { prio: Map<number, number> } {
  const prio = new Map(Object.entries(start).map(([k, v]) => [Number(k), v]));
  const has = (pid: number) => {
    if (!prio.has(pid)) throw new Error("ESRCH");
  };
  return { prio, get: (pid) => (has(pid), prio.get(pid)!), set: (pid, p) => (has(pid), void prio.set(pid, p)) };
}

test("lowers each process once and gives back the priority it had", () => {
  const os = fakeOs({ 10: 0, 11: 0, 12: LOW + 5 });
  let pids = [10, 12];
  const hold = new PriorityHold(() => pids, os);
  assert.equal(hold.lower(), 1, "12 is already lower: left alone");
  assert.equal(os.prio.get(10), LOW);
  assert.equal(hold.lower(), 0, "safe to call again");
  pids = [10, 11, 12];
  assert.equal(hold.lower(), 1, "a process started meanwhile is lowered too");
  assert.equal(hold.size, 2);
  assert.equal(hold.restore(), 2);
  assert.deepEqual([os.prio.get(10), os.prio.get(11), os.prio.get(12)], [0, 0, LOW + 5]);
  assert.equal(hold.size, 0);
});

test("ended processes are skipped without an error", () => {
  const os = fakeOs({ 20: 0 });
  const hold = new PriorityHold(() => [20, 21], os);
  assert.equal(hold.lower(), 1);
  os.prio.delete(20);
  assert.equal(hold.restore(), 0);
});
