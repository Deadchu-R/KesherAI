import assert from "node:assert/strict";
import { test } from "node:test";
import type { ConversationSummary } from "@kesher/shared";
import { WATCH_THREADS, watchThreadsProjection } from "./watch-threads.js";

function chat(i: number, extra: Partial<ConversationSummary> = {}): ConversationSummary {
  return { id: `c${i}`, title: `Chat ${i}`, updatedAt: new Date(2026, 0, 1, 0, i).toISOString(), ...extra } as ConversationSummary;
}

test("the projection holds at most 20 threads, newest first, without runs or tests", () => {
  const all = Array.from({ length: 30 }, (_, i) => chat(i));
  all.push(chat(99, { test: true }));
  const p = watchThreadsProjection(all, () => false);
  assert.equal(p.threads.length, WATCH_THREADS);
  assert.equal(p.threads[0]!.id, "c29");
  assert.ok(!p.threads.some((t) => t.id === "c99"));
});

test("the revision changes only when the projection changes", () => {
  const all = [chat(1), chat(2)];
  const a = watchThreadsProjection(all, () => false);
  assert.equal(a.rev, watchThreadsProjection(all, () => false).rev);
  assert.notEqual(a.rev, watchThreadsProjection(all, (id) => id === "c1").rev);
});
