import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createEditorCrdt } from './editor-crdt.js';
import type { HlcTimestamp } from './hlc.js';

function ts(wallMs: number, counter: number, nodeId: string): HlcTimestamp {
  return { wallMs, counter, nodeId };
}

describe('EditorCrdt', () => {
  it('inserts characters and returns visible text', () => {
    const doc = createEditorCrdt();
    doc.insert(-1, 'H', ts(100, 0, 'pc'));
    doc.insert(0, 'i', ts(200, 0, 'pc'));
    assert.equal(doc.text(), 'Hi');
  });

  it('deletes characters by visible index', () => {
    const doc = createEditorCrdt();
    doc.insert(-1, 'A', ts(100, 0, 'pc'));
    doc.insert(0, 'B', ts(200, 0, 'pc'));
    doc.deleteAt(0);
    assert.equal(doc.text(), 'B');
  });

  it('applies remote inserts idempotently', () => {
    const doc = createEditorCrdt();
    const char = { id: { ts: ts(100, 0, 'phone'), pos: 0 }, value: 'X', deleted: false };
    assert.equal(doc.applyRemoteInsert(char), true);
    assert.equal(doc.applyRemoteInsert(char), false);
    assert.equal(doc.text(), 'X');
  });

  it('applies remote deletes idempotently', () => {
    const doc = createEditorCrdt();
    doc.insert(-1, 'Y', ts(100, 0, 'pc'));
    const id = { ts: ts(100, 0, 'pc'), pos: 0 };
    assert.equal(doc.applyRemoteDelete(id), true);
    assert.equal(doc.applyRemoteDelete(id), false);
    assert.equal(doc.text(), '');
  });
});