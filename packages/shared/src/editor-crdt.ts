/**
 * Thin Automerge CRDT wrapper for editor documents in PC-to-phone sync.
 *
 * The goal is deterministic convergence: two devices editing the same document offline must arrive at identical state
 * when they exchange changes, regardless of message order or timing. Automerge already guarantees this; this module
 * adds a stable API that fits KesherAI's sync surface and keeps the dependency optional (callers pass in the
 * `@automerge/automerge` namespace so this file stays free of hard imports and can run in environments where the
 * package is loaded lazily or replaced by a compatible shim).
 *
 * Wire format: {@link DocSnapshot} carries the binary doc plus its last HLC so the sync layer can decide whether an
 * incoming snapshot is newer than what it already has without opening the doc.
 */

import { compareHlc, type Hlc } from "./hlc.js";

/** Minimal subset of the Automerge API this wrapper relies on. Keeps the binding swappable. */
export interface AutomergeBinding<T> {
 init(): T;
 load(binary: Uint8Array): T;
 save(doc: T): Uint8Array;
 change<S extends T>(doc: S, fn: (d: S) => void): S;
 merge(local: T, remote: T): T;
 getChanges(old: T, neu: T): unknown[];
 applyChanges(doc: T, changes: unknown[]): T;
 equals(a: T, b: T): boolean;
}

export interface DocSnapshot {
 /** Last HLC that touched this document (wire form). Used for cheap "is this newer?" checks. */
 readonly hlc: Hlc;
 /** Automerge's serialized document bytes. */
 readonly data: Uint8Array;
}

export interface EditorCrdtDeps<T> {
 readonly automerge: AutomergeBinding<T>;
}

export class EditorCrdt<T> {
 private readonly am: AutomergeBinding<T>;
 private doc: T;
 private lastHlc: Hlc | undefined;

 constructor(deps: EditorCrdtDeps<T>, initial?: DocSnapshot) {
 this.am = deps.automerge;
 this.doc = initial ? this.am.load(initial.data) : this.am.init();
 this.lastHlc = initial?.hlc;
 }

 /** Apply a local edit and return the new snapshot together with the HLC that represents it. */
 applyLocal(hlc: Hlc, mutate: (doc: T) => void): DocSnapshot {
 this.doc = this.am.change(this.doc, mutate);
 this.lastHlc = hlc;
 return this.snapshot(hlc);
 }

 /**
 * Merge a remote snapshot into this document. Returns true when the local state changed. Deterministic: applying
 * the same set of remote snapshots in any order yields the same final doc.
 */
 applyRemote(remote: DocSnapshot): { changed: boolean; snapshot: DocSnapshot } {
 const incoming = this.am.load(remote.data);
 const before = this.doc;
 this.doc = this.am.merge(this.doc, incoming);
 const changed = !this.am.equals(before, this.doc);
 const winner = pickNewer(this.lastHlc, remote.hlc);
 if (winner) this.lastHlc = winner;
 return { changed, snapshot: this.snapshot(this.lastHlc ?? remote.hlc) };
 }

 /** Read-only view of the current document. Never mutate directly; use {@link applyLocal}. */
 read(): T {
 return this.doc;
 }

 /** Serialize the current state for storage or transmission. */
 snapshot(hlc?: Hlc): DocSnapshot {
 const h = hlc ?? this.lastHlc;
 if (!h) throw new Error("editor-crdt: cannot snapshot without an HLC");
 return { hlc: h, data: this.am.save(this.doc) };
 }
}

function pickNewer(a: Hlc | undefined, b: Hlc | undefined): Hlc | undefined {
 if (!a) return b;
 if (!b) return a;
 return compareHlc(a, b) >= 0 ? a : b;
}