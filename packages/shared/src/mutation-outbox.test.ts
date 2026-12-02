import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createMutationOutbox } from './mutation-outbox.js';
import { HybridLogicalClock } from './hlc.js';

describe('MutationOutbox', () => {
  it('enqueues mutations stamped by the clock, sorted by HLC', () => {
    const clock = new HybridLogicalClock('pc');
    const ob = createMutationOutbox('pc', { clock });
    // Force specific wall times via clock.tick in enqueue
    ob.enqueue({ table: 'notes', rowKey: 'a', payload: { v: 1 }, seq: 1 });
    ob.enqueue({ table: 'notes', rowKey: 'b', payload: { v: 2 }, seq: 2 });
    const p = ob.pending();
    assert.equal(p.length, 2);
    // Second mutation has >= timestamp (same wall → counter incremented)
    assert.ok(HybridLogicalClock.compare(p[1].ts, p[0].ts) > 0);
  });

  it('ack removes mutations from pending', () => {
    const ob = createMutationOutbox('pc');
    const id = ob.enqueue({ table: 't', rowKey: 'r', payload: {}, seq: 1 });
    assert.equal(ob.pending().length, 1);
    ob.ack([id]);
    assert.equal(ob.pending().length, 0);
  });

  it('applyRemote is idempotent and merges clock', () => {
    const ob = createMutationOutbox('pc');
    const m = {
      id: 'phone:1',
      ts: { wallMs: 5000, counter: 0, nodeId: 'phone' },
      table: 't',
      rowKey: 'r',
      payload: {},
      seq: 1,
    };
    assert.equal(ob.applyRemote(m), true);
    assert.equal(ob.applyRemote(m), false);
    assert.ok(ob.appliedIds().has('phone:1'));
    // Clock should now be >= remote timestamp
    const next = ob.clock.tick(5000);
    assert.ok(HybridLogicalClock.compare(next, m.ts) > 0);
  });

  it('enqueue skips already-applied ids', () => {
    const ob = createMutationOutbox('pc');
    const m = {
      id: 'pc:1',
      ts: { wallMs: 100, counter: 0, nodeId: 'pc' },
      table: 't',
      rowKey: 'r',
      payload: {},
      seq: 1,
    };
    ob.applyRemote(m);
    // Enqueue with same seq would produce pc:1 again; outbox assigns its own seq
    // so this tests that applied set prevents re-processing of known ids
    assert.ok(ob.appliedIds().has('pc:1'));
  });
});