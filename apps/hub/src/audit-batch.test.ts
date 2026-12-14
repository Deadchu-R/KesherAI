import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { AuditBatcher, AUDIT_FLUSH_MS } from "./audit-batch.js";
import { MemoryStore, type AuditRow } from "./store.js";

describe("AuditBatcher", () => {
  test("buffers rows and flushes after the interval", () => {
    const store = new MemoryStore();
    let scheduledMs = 0;
    let scheduledFn: (() => void) | undefined;
    const batcher = new AuditBatcher({
      store,
      now: () => 1000,
      schedule: (fn, ms) => {
        scheduledMs = ms;
        scheduledFn = fn;
      },
    });

    batcher.add({ ts: 1000, action: "a" });
    batcher.add({ ts: 1001, action: "b" });
    assert.equal(batcher.pendingCount, 2);
    assert.equal(store.auditList(10).length, 0);
    assert.equal(scheduledMs, AUDIT_FLUSH_MS);

    assert.ok(scheduledFn);
     scheduledFn();
     assert.equal(batcher.pendingCount, 0);
     const rows = store.auditList(10);
     assert.equal(rows.length, 2);
     // auditList returns newest-first; the batch was flushed in insertion order.
     assert.equal(rows[1].action, "a");
     assert.equal(rows[0].action, "b");
  });

  test("does not schedule a second flush while one is pending", () => {
    const store = new MemoryStore();
    let scheduleCalls = 0;
    const batcher = new AuditBatcher({
      store,
      now: () => 1000,
      schedule: (_fn, _ms) => {
        scheduleCalls++;
      },
    });

    batcher.add({ ts: 1000, action: "a" });
    batcher.add({ ts: 1001, action: "b" });
    assert.equal(scheduleCalls, 1);
  });

  test("drops remaining rows when storage refuses", () => {
        let writes = 0;
        const store = new MemoryStore();
        const orig = store.audit.bind(store);
        store.audit = (row: AuditRow) => {
          writes++;
          if (writes > 1) throw new Error("storage-limit");
          orig(row);
        };
        const warnings: string[] = [];
        // Use a deferred schedule so all three adds land in one batch before the flush runs.
        let pendingFlush: (() => void) | undefined;
        const batcher = new AuditBatcher({
          store,
          now: () => 1000,
          schedule: (fn) => {
            pendingFlush = fn;
          },
          warn: (m) => warnings.push(m),
        });

        batcher.add({ ts: 1000, action: "a" });
        batcher.add({ ts: 1001, action: "b" });
        batcher.add({ ts: 1002, action: "c" });
        assert.ok(pendingFlush);
        pendingFlush();
        // First row written, second throws and stops the batch; third never attempted.
        assert.equal(writes, 2);
        assert.equal(store.auditList(10).length, 1);
        assert.equal(warnings.length, 1);
        assert.match(warnings[0], /audit batch dropped/);
      });

  test("flush is a no-op when nothing is pending", () => {
    const store = new MemoryStore();
    const batcher = new AuditBatcher({ store, now: () => 1000, schedule: () => {} });
    batcher.flush();
    assert.equal(store.auditList(10).length, 0);
  });
});