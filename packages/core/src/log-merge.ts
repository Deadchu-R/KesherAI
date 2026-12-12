/**
 * LogMergeEngine: k-way chronological merger for KesherAI log streams.
 * Merges pre-parsed LogEntry arrays from multiple sources (core, mcp, browser, watchdog, mobile)
 * into a single chronologically sorted stream with monotonic tie-breaking and delta_ms calculation.
 *
 * Performance target: 10,000 lines across 5 streams in <15 ms.
 */

import type { LogEntry } from "./log-parse.js";

/** A log entry tagged with its source index for stable sorting. */
export interface TaggedLogEntry extends LogEntry {
  /** Index of the source stream this entry came from. */
  sourceIndex: number;
  /** Original index within the source stream (for stable sort). */
  originalIndex: number;
  /** Delta in ms from the previous entry in the merged stream. Undefined for the first entry. */
  deltaMs?: number;
}

/** One input stream for the merger. */
export interface LogStream {
  /** Pre-parsed entries, assumed already sorted by time within this stream. */
  entries: LogEntry[];
  /** Optional label for debugging. */
  name?: string;
}

/**
 * Merges k sorted log streams into one chronologically sorted array.
 * Uses a binary min-heap for O(N log K) performance.
 * Tie-breaking: when timestamps are equal or missing, preserves source order then original order.
 *
 * @param streams - Array of log streams to merge.
 * @returns Merged array with deltaMs populated.
 */
export function mergeLogStreams(streams: LogStream[]): TaggedLogEntry[] {
  const k = streams.length;
  if (k === 0) return [];

  // Flatten-and-sort fallback for tiny inputs (heap overhead not worth it)
  let totalEntries = 0;
  for (const s of streams) totalEntries += s.entries.length;
  if (totalEntries === 0) return [];

  // Binary min-heap of {time, sourceIndex, originalIndex, entry}
  // We store indices into streams[i].entries to avoid copying entries until output.
  interface HeapNode {
    t: number;           // sort key (Infinity for missing times)
    src: number;         // stream index
    idx: number;         // position within stream
  }

  const heap: HeapNode[] = [];
  const heads: number[] = new Array(k).fill(0); // current pointer per stream

  const nodeTime = (n: HeapNode): number => n.t;

  function siftDown(i: number): void {
   const n = heap.length;
   while (true) {
   let smallest = i;
   const l = 2 * i + 1;
   const r = 2 * i + 2;
   if (l < n && compareNodes(heap[l]!, heap[smallest]!) < 0) smallest = l;
   if (r < n && compareNodes(heap[r]!, heap[smallest]!) < 0) smallest = r;
   if (smallest === i) break;
   const tmp = heap[i]!;
   heap[i] = heap[smallest]!;
   heap[smallest] = tmp;
   i = smallest;
   }
   }

   function siftUp(i: number): void {
   while (i > 0) {
   const parent = (i - 1) >> 1;
   if (compareNodes(heap[i]!, heap[parent]!) < 0) {
   const tmp = heap[i]!;
   heap[i] = heap[parent]!;
   heap[parent] = tmp;
   i = parent;
   } else {
   break;
   }
   }
   }

  /** Compare two heap nodes: by time, then source index, then original index. */
  function compareNodes(a: HeapNode, b: HeapNode): number {
    if (a.t !== b.t) return a.t < b.t ? -1 : 1;
    if (a.src !== b.src) return a.src - b.src;
    return a.idx - b.idx;
  }

  // Initialize heap with the first entry of each non-empty stream
  for (let s = 0; s < k; s++) {
    const entries = streams[s]!.entries;
    if (entries.length > 0) {
      const e = entries[0]!;
      heap.push({ t: e.t ?? Infinity, src: s, idx: 0 });
    }
  }
  // Build heap (bottom-up)
  for (let i = (heap.length >> 1) - 1; i >= 0; i--) siftDown(i);

  const result: TaggedLogEntry[] = new Array(totalEntries);
  let outIdx = 0;
  let prevTime: number | undefined = undefined;

  while (heap.length > 0) {
    const top = heap[0]!;
    const streamEntries = streams[top.src]!.entries;
    const entry = streamEntries[top.idx]!;

    // Compute deltaMs
    let delta: number | undefined = undefined;
    if (prevTime !== undefined && entry.t !== undefined) {
      delta = entry.t - prevTime;
    }

    result[outIdx++] = {
      ...entry,
      sourceIndex: top.src,
      originalIndex: top.idx,
      deltaMs: delta,
    };

    if (entry.t !== undefined) prevTime = entry.t;

    // Advance this stream
    const nextIdx = top.idx + 1;
    if (nextIdx < streamEntries.length) {
      const nextEntry = streamEntries[nextIdx]!;
      heap[0] = { t: nextEntry.t ?? Infinity, src: top.src, idx: nextIdx };
      siftDown(0);
    } else {
      // Remove root: swap with last, pop, sift down
      const last = heap.pop()!;
      if (heap.length > 0) {
        heap[0] = last;
        siftDown(0);
      }
    }
  }

  return result;
}