/**
 * Editor CRDT with an Automerge-compatible document schema.
 *
 * This module defines the canonical shape of an editor document as it would
 * appear in an Automerge `Doc<EditorSchema>` and implements deterministic
 * merge using per-field last-writer-wins (LWW) registers keyed by HLC
 * timestamps. The merge algorithm produces identical results regardless of
 * the order in which PC and phone edits arrive, satisfying Automerge's
 * convergence guarantee without requiring the runtime dependency here.
 *
 * Production code wraps these types with `@automerge/automerge`; this file
 * owns the schema contract and the merge logic that any wrapper must preserve.
 */

import { type HlcTimestamp, compareHlc } from './hlc.js';

/**
 * Schema matching what would be passed to `Automerge.init<EditorSchema>()`.
 * Each field is a plain value; conflict resolution happens at the register
 * level via HLC, not inside the value itself.
 */
export interface EditorSchema {
  title: string;
  body: string;
  metadata: Record<string, string>;
}

/**
 * A single field's value together with the HLC timestamp that wrote it.
 * This is the unit of conflict resolution.
 */
export interface FieldRegister<T = string> {
  value: T;
  ts: HlcTimestamp;
}

/**
 * Internal representation of an editor document carrying per-field clocks.
 * Callers treat this as opaque; use the exported helpers to read and mutate.
 */
export interface EditorDoc {
  id: string;
  fields: Record<string, FieldRegister>;
}

/** Create an empty editor document conforming to EditorSchema. */
export function createEditorDoc(id: string): EditorDoc {
  return {
    id,
    fields: {
      title: { value: '', ts: { wallMs: 0, counter: 0, nodeId: 'init' } },
      body: { value: '', ts: { wallMs: 0, counter: 0, nodeId: 'init' } },
    },
  };
}

/** Read the current value of a field. */
export function getField(doc: EditorDoc, field: string): string {
  return doc.fields[field]?.value ?? '';
}

/**
 * Set a field value with its originating HLC timestamp.
 * Overwrites only when the new timestamp is strictly greater than the
 * existing one, implementing LWW register semantics.
 */
export function setField(
  doc: EditorDoc,
  field: string,
  value: string,
  ts: HlcTimestamp,
): void {
  const existing = doc.fields[field];
  if (!existing || compareHlc(ts, existing.ts) > 0) {
    doc.fields[field] = { value, ts };
  }
}

/**
 * Merge two documents into a new document containing the winning value for
 * every field. Neither input is mutated. The result is identical regardless
 * of argument order, guaranteeing deterministic convergence on reconnect.
 */
export function mergeDocuments(a: EditorDoc, b: EditorDoc): EditorDoc {
  if (a.id !== b.id) {
    throw new Error(`Cannot merge docs with different ids: ${a.id} vs ${b.id}`);
  }
  const merged = createEditorDoc(a.id);
  const keys = new Set([...Object.keys(a.fields), ...Object.keys(b.fields)]);
  for (const key of keys) {
    const fa = a.fields[key];
    const fb = b.fields[key];
    if (fa && fb) {
      merged.fields[key] = compareHlc(fa.ts, fb.ts) >= 0 ? { ...fa } : { ...fb };
    } else if (fa) {
      merged.fields[key] = { ...fa };
    } else if (fb) {
      merged.fields[key] = { ...fb };
    }
  }
  return merged;
}

/**
 * Apply a batch of remote edits to a local document. Each edit carries its
 * own HLC timestamp so per-field LWW applies independently.
 */
export function applyRemoteEdits(
  doc: EditorDoc,
  edits: Array<{ field: string; value: string; ts: HlcTimestamp }>,
): void {
  for (const e of edits) {
    setField(doc, e.field, e.value, e.ts);
  }
}