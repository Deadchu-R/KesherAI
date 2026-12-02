import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createEditorCrdt } from './editor-crdt.js';
import { createMutationOutbox } from './mutation-outbox.js';
import { HybridLogicalClock } from './hlc.js';

/**
 * Simulates two devices editing offline then syncing.
 * Verifies deterministic convergence with zero lost edits.
 */

interface DeviceState {
  nodeId: string;
  clock: HybridLogicalClock;
  crdt: ReturnType<typeof createEditorCrdt>;
  outbox: ReturnType<typeof createMutationOutbox>;
}

function createDevice(nodeId: string): DeviceState {
  const clock = new HybridLogicalClock(nodeId);
  return {
    nodeId,
    clock,
    crdt: createEditorCrdt(),
    outbox: createMutationOutbox(nodeId, { clock }),
  };
}

function localInsert(d: DeviceState, afterIndex: number, value: string, nowMs: number) {
  const ts = d.clock.tick(nowMs);
  d.crdt.insert(afterIndex, value, ts);
  d.outbox.enqueue({
    table: 'doc',
    rowKey: 'main',
    payload: { op: 'insert', afterIndex, value },
    seq: 0, // outbox assigns its own seq
  });
}

function sync(a: DeviceState, b: DeviceState) {
  // Deliver a's pending to b
  for (const m of a.outbox.pending()) {
    if (b.outbox.applyRemote(m)) {
      const p = m.payload as { op: string; afterIndex: number; value: string };
      if (p.op === 'insert') {
        b.crdt.applyRemoteInsert({
          id: { ts: m.ts, pos: p.afterIndex + 1 },
          value: p.value,
          deleted: false,
        });
      }
    }
  }
  a.outbox.ack(a.outbox.pending().map(m => m.id));

  // Deliver b's pending to a
  for (const m of b.outbox.pending()) {
    if (a.outbox.applyRemote(m)) {
      const p = m.payload as { op: string; afterIndex: number; value: string };
      if (p.op === 'insert') {
        a.crdt.applyRemoteInsert({
          id: { ts: m.ts, pos: p.afterIndex + 1 },
          value: p.value,
          deleted: false,
        });
      }
    }
  }
  b.outbox.ack(b.outbox.pending().map(m => m.id));
}

describe('Convergence', () => {
  it('concurrent inserts at same position converge deterministically', () => {
    const pc = createDevice('pc');
    const phone = createDevice('phone');

    // Both start with "AB"
    localInsert(pc, -1, 'A', 1000);
    localInsert(pc, 0, 'B', 1001);
    sync(pc, phone);
    assert.equal(phone.crdt.text(), 'AB');

    // Offline: PC inserts "X" after A, phone inserts "Y" after A, same wall time
    localInsert(pc, 0, 'X', 2000);
    localInsert(phone, 0, 'Y', 2000);

    // Before sync they diverge
    assert.notEqual(pc.crdt.text(), phone.crdt.text());

    sync(pc, phone);

    // After sync: identical text, no lost chars
    assert.equal(pc.crdt.text(), phone.crdt.text());
    assert.ok(pc.crdt.text().includes('X'));
    assert.ok(pc.crdt.text().includes('Y'));
    assert.ok(pc.crdt.text().includes('A'));
    assert.ok(pc.crdt.text().includes('B'));
  });

  it('outbox mutations are never lost during sync', () => {
    const pc = createDevice('pc');
    const phone = createDevice('phone');

    for (let i = 0; i < 5; i++) {
      localInsert(pc, -1, String(i), 1000 + i);
    }
    for (let i = 0; i < 3; i++) {
      localInsert(phone, -1, String.fromCharCode(65 + i), 1000 + i);
    }

    sync(pc, phone);

    const pcText = pc.crdt.text();
    const phoneText = phone.crdt.text();
    assert.equal(pcText, phoneText);
    for (let i = 0; i < 5; i++) assert.ok(pcText.includes(String(i)));
    for (let i = 0; i < 3; i++) assert.ok(pcText.includes(String.fromCharCode(65 + i)));
  });

  it('repeated syncs are idempotent (no duplicated chars)', () => {
    const pc = createDevice('pc');
    const phone = createDevice('phone');

    localInsert(pc, -1, 'Z', 1000);
    sync(pc, phone);
    sync(pc, phone);
    sync(pc, phone);

    assert.equal(pc.crdt.text(), 'Z');
    assert.equal(phone.crdt.text(), 'Z');
  });
});