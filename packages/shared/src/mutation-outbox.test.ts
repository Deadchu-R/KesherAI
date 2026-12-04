import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MutationOutbox, type OutboxMutation } from './mutation-outbox.js';

function makeMutation(nodeId: string, seq: number, wallMs: number): OutboxMutation {
  return {
    nodeId,
    seq,
    ts: { wallMs, counter: 0, nodeId },
    table: 'items',
    rowId: `row-${seq}`,
    payload: { v: seq },
  };
}

describe('MutationOutbox', () => {
  it('drain returns mutations in HLC order', () => {
    const box = new MutationOutbox();
    box.add(makeMutation('pc', 1, 3000));
    box.add(makeMutation('phone', 1, 1000));
    box.add(makeMutation('pc', 2, 2000));
    const items = box.drain();
    assert.equal(items.length, 3);
    assert.equal(items[0].ts.wallMs, 1000);
    assert.equal(items[1].ts.wallMs, 2000);
    assert.equal(items[2].ts.wallMs, 3000);
  });

  it('duplicate adds are idempotent', () => {
    const box = new MutationOutbox();
    const m = makeMutation('pc', 1, 1000);
    box.add(m);
    box.add(m);
    assert.equal(box.size(), 1);
  });

  it('acknowledge removes mutation and prevents re-add', () => {
    const box = new MutationOutbox();
    box.add(makeMutation('pc', 1, 1000));
    box.acknowledge('pc', 1);
    assert.equal(box.size(), 0);
    assert.ok(box.isAcked('pc', 1));
    box.add(makeMutation('pc', 1, 1000));
    assert.equal(box.size(), 0);
  });

  it('drain is stable across repeated calls', () => {
    const box = new MutationOutbox();
    box.add(makeMutation('pc', 1, 2000));
    box.add(makeMutation('phone', 1, 2000));
    const first = box.drain().map((m) => `${m.nodeId}:${m.seq}`);
    const second = box.drain().map((m) => `${m.nodeId}:${m.seq}`);
    assert.deepEqual(first, second);
  });
});