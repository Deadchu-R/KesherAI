import { test } from "node:test";
import assert from "node:assert/strict";
import { CachedStore } from "./cached-store.js";
import { HubStorageError } from "./storage-guard.js";
import { MemoryStore } from "./store.js";

const line = (n: number) => ({ ts: n, action: `a${n}` });

test("audit lines are written in a batch, and the owner page still sees them at once", () => {
  const mem = new MemoryStore();
  const cache = new CachedStore(mem, { auditBatch: 3 });
  cache.audit(line(1));
  cache.audit(line(2));
  assert.equal(mem.auditList(10).length, 0, "nothing written yet");
  assert.deepEqual(cache.auditList(10).map((a) => a.ts), [2, 1], "memory shows them, newest first");
  cache.audit(line(3));
  assert.equal(mem.auditList(10).length, 3, "the third line flushes the batch");
  assert.equal(cache.auditWaiting, 0);
});

test("a flush on demand (cleanup) writes what waits; without a batch size each line is written at once", () => {
  const mem = new MemoryStore();
  const cache = new CachedStore(mem, { auditBatch: 8 });
  cache.audit(line(1));
  assert.equal(cache.flushAudit(), 1);
  assert.equal(mem.auditList(10).length, 1);
  const plain = new MemoryStore();
  new CachedStore(plain).audit(line(5));
  assert.equal(plain.auditList(10).length, 1);
});

test("a refused flush keeps the lines for the next try (hub quota used up)", () => {
  const mem = new MemoryStore();
  let refuse = true;
  const inner = new Proxy(mem, {
    get(t, p, r) {
      const v = Reflect.get(t, p, r) as unknown;
      if (p !== "audit" || typeof v !== "function") return v;
      return (row: never) => {
        if (refuse) throw new HubStorageError("hub-storage-limit", new Error("quota"));
        return (v as (x: never) => void).call(t, row);
      };
    },
  });
  const cache = new CachedStore(inner, { auditBatch: 2 });
  cache.audit(line(1));
  cache.audit(line(2));
  assert.equal(cache.auditWaiting, 2, "kept in memory");
  refuse = false;
  assert.equal(cache.flushAudit(), 2);
  assert.deepEqual(mem.auditList(10).map((a) => a.ts).sort(), [1, 2]);
});
