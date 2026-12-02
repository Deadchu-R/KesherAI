import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { HybridLogicalClock, compareHlc, hlcToString, hlcFromString } from './hlc.js';

describe('HybridLogicalClock', () => {
  it('tick advances counter when wall clock does not move', () => {
    let now = 1000;
    const clock = new HybridLogicalClock('pc', () => now);
    const t1 = clock.tick();
    const t2 = clock.tick();
    assert.equal(t1.wallMs, 1000);
    assert.equal(t2.wallMs, 1000);
    assert.equal(t2.counter, t1.counter + 1);
    assert.ok(compareHlc(t2, t1) > 0);
  });

  it('tick resets counter when wall clock moves forward', () => {
    let now = 1000;
    const clock = new HybridLogicalClock('pc', () => now);
    clock.tick();
    now = 2000;
    const t2 = clock.tick();
    assert.equal(t2.wallMs, 2000);
    assert.equal(t2.counter, 0);
  });

  it('receive merges remote timestamp ahead of local', () => {
    const clock = new HybridLogicalClock('pc', () => 1000);
    clock.tick();
    clock.receive({ wallMs: 5000, counter: 7, nodeId: 'phone' });
    const t = clock.tick();
    assert.equal(t.wallMs, 5000);
    assert.ok(t.counter >= 8);
  });

  it('receive keeps monotonicity when remote is behind', () => {
    const clock = new HybridLogicalClock('pc', () => 5000);
    const local = clock.tick();
    clock.receive({ wallMs: 1000, counter: 0, nodeId: 'phone' });
    const after = clock.tick();
    assert.ok(compareHlc(after, local) > 0);
  });

  it('compareHlc orders by wallMs then counter then nodeId', () => {
    assert.ok(compareHlc({ wallMs: 1, counter: 0, nodeId: 'a' }, { wallMs: 2, counter: 0, nodeId: 'a' }) < 0);
    assert.ok(compareHlc({ wallMs: 1, counter: 0, nodeId: 'a' }, { wallMs: 1, counter: 1, nodeId: 'a' }) < 0);
    assert.ok(compareHlc({ wallMs: 1, counter: 0, nodeId: 'a' }, { wallMs: 1, counter: 0, nodeId: 'b' }) < 0);
    assert.equal(compareHlc({ wallMs: 1, counter: 0, nodeId: 'a' }, { wallMs: 1, counter: 0, nodeId: 'a' }), 0);
  });

  it('hlcToString and hlcFromString round-trip', () => {
    const ts = { wallMs: 1700000000000, counter: 42, nodeId: 'device-x' };
    const s = hlcToString(ts);
    const parsed = hlcFromString(s);
    assert.deepEqual(parsed, ts);
  });
});