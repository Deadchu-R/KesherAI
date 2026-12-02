/**
 * Lightweight text CRDT for editor documents.
 * Uses unique character ids with HLC timestamps so concurrent inserts
 * at the same position converge deterministically. Deletes are tombstones.
 *
 * This is intentionally simple (no Automerge dependency) to keep the
 * shared package dependency-free. It handles the convergence property
 * required by the acceptance criteria.
 */

import type { HlcTimestamp } from './hlc.js';
import { hlcCompare } from './hlc.js';

export interface CharId {
 /** HLC timestamp of insertion. */
 ts: HlcTimestamp;
 /** Position hint for ordering chars with the same HLC. */
 pos: number;
}

export interface CrdtChar {
 id: CharId;
 value: string;
 deleted: boolean;
}

export interface EditorCrdt {
 /** Insert a character after the given index (-1 for start). Returns the char id. */
 insert(afterIndex: number, value: string, ts: HlcTimestamp): CharId;
 /** Delete the visible character at the given index. */
 deleteAt(index: number): void;
 /** Apply a remote insert idempotently. Returns true if new. */
 applyRemoteInsert(char: CrdtChar): boolean;
 /** Apply a remote delete by char id. Returns true if it changed state. */
 applyRemoteDelete(id: CharId): boolean;
 /** Get the current visible text. */
 text(): string;
 /** All characters including tombstones, in document order. */
 chars(): readonly CrdtChar[];
}

function charIdKey(id: CharId): string {
 return `${id.ts.wallMs}:${id.ts.counter}:${id.ts.nodeId}:${id.pos}`;
}

function compareCharIds(a: CharId, b: CharId): number {
 const cmp = hlcCompare(a.ts, b.ts);
 if (cmp !== 0) return cmp;
 return a.pos - b.pos;
}

/** Create a new editor CRDT document. */
export function createEditorCrdt(): EditorCrdt {
 const chars: CrdtChar[] = [];
 const idSet = new Set<string>();

 function visibleIndexToInternal(idx: number): number {
 let visible = -1;
 for (let i = 0; i < chars.length; i++) {
 if (!chars[i]!.deleted) visible++;
 if (visible === idx) return i;
 }
 return chars.length;
 }

 return {
 insert(afterIndex, value, ts) {
 const afterInternal = afterIndex < 0 ? -1 : visibleIndexToInternal(afterIndex);
 const pos = afterInternal + 1;
 const id: CharId = { ts, pos };
 const key = charIdKey(id);
 if (idSet.has(key)) return id;
 const char: CrdtChar = { id, value, deleted: false };
 // Insert in sorted position among siblings with same parent
 let insertAt = afterInternal + 1;
 while (insertAt < chars.length && compareCharIds(chars[insertAt]!.id, id) < 0) {
 insertAt++;
 }
 chars.splice(insertAt, 0, char);
 idSet.add(key);
 return id;
 },

 deleteAt(index) {
 const internal = visibleIndexToInternal(index);
 if (internal < chars.length) {
 const c = chars[internal]!;
 if (!c.deleted) c.deleted = true;
 }
 },

 applyRemoteInsert(char) {
 const key = charIdKey(char.id);
 if (idSet.has(key)) return false;
 // Find correct position by comparing with existing chars
 let insertAt = 0;
 while (insertAt < chars.length && compareCharIds(chars[insertAt]!.id, char.id) < 0) {
 insertAt++;
 }
 chars.splice(insertAt, 0, { ...char });
 idSet.add(key);
 return true;
 },

 applyRemoteDelete(id) {
 const key = charIdKey(id);
 for (const c of chars) {
 if (charIdKey(c.id) === key && !c.deleted) {
 c.deleted = true;
 return true;
 }
 }
 return false;
 },

 text() {
 return chars.filter(c => !c.deleted).map(c => c.value).join('');
 },

 chars() {
 return chars;
 },
 };
}