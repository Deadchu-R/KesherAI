import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { HybridLogicalClock } from './hlc.js';
import { MutationOutbox } from './mutation-outbox.js';
import { createEditorDoc, setField, getField, mergeDocuments } from './editor-crdt.js';

/**
 * End-to-end convergence test: PC and phone edit the same document while
 * offline, then reconnect. Both sides must arrive at the identical final
 * state with zero lost edits, regardless of message delivery order.
 */
describe('Offline convergence (PC ↔ phone)', () => {
  it('converges deterministically after simultaneous offline edits', () => {
    // Two independent clocks, simulating devices with drifted wall time.
    let pcNow = 1000;
    let phoneNow = 5000; // phone clock is ahead
    const pcClock = new HybridLogicalClock('pc', () => pcNow);
    const phoneClock = new HybridLogicalClock('phone', () => phoneNow);

    // Each device has its own outbox for mutations produced while offline.
    const pcOutbox = new MutationOutbox();
    const phoneOutbox = new MutationOutbox();

    // Both start from the same base document.
    const pcDoc = createEditorDoc('doc-1');
    const phoneDoc = createEditorDoc('doc-1');

    // --- Offline phase: concurrent edits on each device ---
    // PC edits title at its local time 2000.
    pcNow = 2000;
    const pcTitleTs = pcClock.tick();
    setField(pcDoc, 'title', 'pc-title', pcTitleTs);
    pcOutbox.add({
      nodeId: 'pc', seq: 1, ts: pcTitleTs,
      table: 'editor_docs', rowId: 'doc-1',
      payload: { field: 'title', value: 'pc-title' },
    });

    // Phone edits body at its local time 6000 (ahead of PC's wall clock).
    phoneNow = 6000;
    const phoneBodyTs = phoneClock.tick();
    setField(phoneDoc, 'body', 'phone-body', phoneBodyTs);
    phoneOutbox.add({
      nodeId: 'phone', seq: 1, ts: phoneBodyTs,
      table: 'editor_docs', rowId: 'doc-1',
      payload: { field: 'body', value: 'phone-body' },
    });

    // Phone also edits title at its local time 7000 — conflicts with PC.
    phoneNow = 7000;
    const phoneTitleTs = phoneClock.tick();
    setField(phoneDoc, 'title', 'phone-title', phoneTitleTs);
    phoneOutbox.add({
      nodeId: 'phone', seq: 2, ts: phoneTitleTs,
      table: 'editor_docs', rowId: 'doc-1',
      payload: { field: 'title', value: 'phone-title' },
    });

    // --- Reconnect phase: exchange outboxes in BOTH orders ---
    const applyOutbox = (
      targetDoc: ReturnType<typeof createEditorDoc>,
      targetClock: HybridLogicalClock,
      outbox: MutationOutbox,
    ) => {
      for (const m of outbox.drain()) {
        targetClock.receive(m.ts);
        const p = m.payload as { field: string; value: string };
        setField(targetDoc, p.field, p.value, m.ts);
      }
    };

    // Order A: PC receives phone's mutations first, then phone receives PC's.
    const pcDocA = createEditorDoc('doc-1');
    setField(pcDocA, 'title', 'pc-title', pcTitleTs);
    const phoneDocA = createEditorDoc('doc-1');
    setField(phoneDocA, 'body', 'phone-body', phoneBodyTs);
    setField(phoneDocA, 'title', 'phone-title', phoneTitleTs);

    applyOutbox(pcDocA, pcClock, phoneOutbox);
    applyOutbox(phoneDocA, phoneClock, pcOutbox);

    // Order B: reversed delivery — phone receives PC first.
    const pcDocB = createEditorDoc('doc-1');
    setField(pcDocB, 'title', 'pc-title', pcTitleTs);
    const phoneDocB = createEditorDoc('doc-1');
    setField(phoneDocB, 'body', 'phone-body', phoneBodyTs);
    setField(phoneDocB, 'title', 'phone-title', phoneTitleTs);

    applyOutbox(phoneDocB, phoneClock, pcOutbox);
    applyOutbox(pcDocB, pcClock, phoneOutbox);

    // All four endpoints must agree on every field.
    assert.equal(getField(pcDocA, 'title'), getField(phoneDocA, 'title'));
    assert.equal(getField(pcDocA, 'body'), getField(phoneDocA, 'body'));
    assert.equal(getField(pcDocA, 'title'), getField(pcDocB, 'title'));
    assert.equal(getField(pcDocA, 'body'), getField(pcDocB, 'body'));
    assert.equal(getField(pcDocA, 'title'), getField(phoneDocB, 'title'));
    assert.equal(getField(pcDocA, 'body'), getField(phoneDocB, 'body'));

    // The winning title must be phone's (higher HLC), body must be phone's.
    assert.equal(getField(pcDocA, 'title'), 'phone-title');
    assert.equal(getField(pcDocA, 'body'), 'phone-body');

    // No mutations were lost: outboxes retain their original pending counts
          // because applyOutbox replays without acknowledging. PC produced 1
          // mutation, phone produced 2; sizes stay at those counts until acked.
          assert.equal(pcOutbox.size(), 1);
          assert.equal(phoneOutbox.size(), 2);
  });

  it('mergeDocuments produces the same result as outbox replay', () => {
    let pcNow = 1000;
    let phoneNow = 4000;
    const pcClock = new HybridLogicalClock('pc', () => pcNow);
    const phoneClock = new HybridLogicalClock('phone', () => phoneNow);

    const pcDoc = createEditorDoc('doc-2');
    const phoneDoc = createEditorDoc('doc-2');

    pcNow = 2000;
    setField(pcDoc, 'title', 'pc-v', pcClock.tick());
    phoneNow = 5000;
    setField(phoneDoc, 'title', 'phone-v', phoneClock.tick());
    setField(phoneDoc, 'body', 'phone-b', phoneClock.tick());

    const merged = mergeDocuments(pcDoc, phoneDoc);
    assert.equal(getField(merged, 'title'), 'phone-v');
    assert.equal(getField(merged, 'body'), 'phone-b');
  });
});