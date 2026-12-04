import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createEditorDoc,
  setField,
  getField,
  mergeDocuments,
  applyRemoteEdits,
} from './editor-crdt.js';
import type { HlcTimestamp } from './hlc.js';

const ts = (wallMs: number, counter: number, nodeId: string): HlcTimestamp => ({
  wallMs,
  counter,
  nodeId,
});

describe('EditorDoc CRDT', () => {
  it('setField keeps higher HLC timestamp', () => {
    const doc = createEditorDoc('d1');
    setField(doc, 'title', 'old', ts(1000, 0, 'pc'));
    setField(doc, 'title', 'new', ts(2000, 0, 'phone'));
    assert.equal(getField(doc, 'title'), 'new');
  });

  it('setField ignores lower HLC timestamp', () => {
    const doc = createEditorDoc('d1');
    setField(doc, 'body', 'latest', ts(5000, 0, 'pc'));
    setField(doc, 'body', 'stale', ts(1000, 0, 'phone'));
    assert.equal(getField(doc, 'body'), 'latest');
  });

  it('mergeDocuments is commutative', () => {
    const a = createEditorDoc('d1');
    setField(a, 'title', 'from-pc', ts(3000, 0, 'pc'));
    setField(a, 'body', 'pc-body', ts(1000, 0, 'pc'));

    const b = createEditorDoc('d1');
    setField(b, 'title', 'from-phone', ts(2000, 0, 'phone'));
    setField(b, 'body', 'phone-body', ts(4000, 0, 'phone'));

    const ab = mergeDocuments(a, b);
    const ba = mergeDocuments(b, a);
    assert.equal(getField(ab, 'title'), getField(ba, 'title'));
    assert.equal(getField(ab, 'body'), getField(ba, 'body'));
    assert.equal(getField(ab, 'title'), 'from-pc');
    assert.equal(getField(ab, 'body'), 'phone-body');
  });

  it('applyRemoteEdits respects per-field HLC', () => {
    const doc = createEditorDoc('d1');
    setField(doc, 'title', 'local', ts(5000, 0, 'pc'));
    applyRemoteEdits(doc, [
      { field: 'title', value: 'remote-old', ts: ts(1000, 0, 'phone') },
      { field: 'body', value: 'remote-new', ts: ts(6000, 0, 'phone') },
    ]);
    assert.equal(getField(doc, 'title'), 'local');
    assert.equal(getField(doc, 'body'), 'remote-new');
  });
});