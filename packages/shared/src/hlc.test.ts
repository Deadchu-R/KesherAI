import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { HybridLogicalClock, hlcToString, hlcFromString, hlcCompare } from './hlc.js';

describe('HybridLogicalClock', () => {
  it('tick advances wall clock and resets counter', () => {
    const clock = new HybridLogicalClock('pc');
    const a = clock.tick(1000);
    assert.equal(a.wallMs, 1000);
    assert.equal(a.counter, 0);
    const b = clock.tick(2000);
    assert.equal(b.wallMs, 2000);
    assert.equal(b.counter, 0);
  });

  it('tick increments counter when wall does not advance', () => {
    const clock = new HybridLogicalClock('pc');
    const a = clock.tick(1000);
    const b = clock.tick(1000);
    assert.equal(b.wallMs, 1000);
    assert.equal(b.counter, 1);
    const c = clock.tick(500); // wall went backwards
    assert.equal(c.wallMs, 1000);
    assert.equal(c.counter, 2);
  });

  it('merge produces timestamp greater than both inputs', () => {
    const clock = new HybridLogicalClock('pc');
    clock.tick(1000); // last = {1000, 0}
    const remote = { wallMs: 1200, counter: 3, nodeId: 'phone' };
    const merged = clock.merge(remote, 1100);
    assert.equal(merged.wallMs, 1200);
    assert.equal(merged.counter, 4); // remote.counter + 1
    assert.ok(HybridLogicalClock.compare(merged, { wallMs: 1000, counter: 0, nodeId: 'pc' }) > 0);
    assert.ok(HybridLogicalClock.compare(merged, remote) > 0);
  });

  it('merge with equal walls takes max counter + 1', () => {
    const clock = new HybridLogicalClock('pc');
    clock.tick(1000); // last = {1000, 0}
    const remote = { wallMs: 1000, counter: 8, nodeId: 'phone' };
    const merged = clock.merge(remote, 900);
    assert.equal(merged.wallMs, 1000);
    assert.equal(merged.counter, 9);
  });

  it('compare orders by wall, then counter, then nodeId', () => {
    const a = { wallMs: 100, counter: 0, nodeId: 'a' };
    const b = { wallMs: 100, counter: 0, nodeId: 'b' };
    const c = { wallMs: 100, counter: 1, nodeId: 'a' };
    assert.ok(HybridLogicalClock.compare(a, b) < 0);
    assert.ok(HybridLogicalClock.compare(b, a) > 0);
    assert.ok(HybridLogicalClock.compare(a, c) < 0);
  });

  it('round-trips through string serialization', () => {
    const ts = { wallMs: 0x123456789abc, counter: 0xdeadbeef, nodeId: 'device-42' };
    const s = hlcToString(ts);
    const parsed = hlcFromString(s);
    assert.deepEqual(parsed, ts);
  });

  it('peek returns null before first tick', () => {
    const clock = new HybridLogicalClock('x');
    assert.equal(clock.peek(), null);
    clock.tick(100);
    assert.notEqual(clock.peek(), null);
  });
});