import assert from "node:assert/strict";
import { test } from "node:test";
import { DesignBatches } from "./design-batch.js";
import { designBatchText, designBatchTools } from "./design-batch-tool.js";
import type { DesignQueueTask } from "./design-queue.js";

const task = (id: string, over: Partial<DesignQueueTask> = {}): DesignQueueTask => ({ id, title: `עיצוב: מסך ${id}`, goal: `Design the screen "Screen ${id}" as a board`, kind: "design", status: "queued", ...over });

function make(tasks: DesignQueueTask[], o: { leaks?: (t: string) => boolean; marks?: Record<string, string>; proposals?: never[] } = {}) {
  const store = { marks: { ...(o.marks ?? {}) } as Record<string, string> };
  const svc = new DesignBatches({ source: async () => ({ tasks, proposals: [] }), leaks: o.leaks ?? (() => false), load: async () => ({ ...store.marks }), save: async (m) => void (store.marks = m), now: () => Date.UTC(2026, 11, 5, 18) });
  return { svc, store };
}

test("list: queue order with categories, asked state and held rows", async () => {
  const { svc } = make([task("t1", { category: "3" }), task("t2", { category: "0a" }), task("t3", { category: "3" }), task("t4", { status: "running" })], { leaks: (t) => t.includes("Screen t3"), marks: { t1: "2026-12-05T10:00:00.000Z" } });
  const l = await svc.list();
  assert.deepEqual(l.rows.map((r) => [r.id, r.category, r.state, !!r.held]), [["t2", "0a", "waiting", false], ["t1", "3", "asked", false], ["t3", "3", "waiting", true]]);
  assert.deepEqual(l.categories, [{ id: "0a", count: 1 }, { id: "3", count: 2 }]);
});

test("build: scope waiting skips asked ones; held ones are reported; nothing matching is an error", async () => {
  const { svc } = make([task("t1", { category: "3" }), task("t2", { category: "3" }), task("t3", { category: "0a" })], { marks: { t1: "x" }, leaks: (t) => t.includes("Screen t3") });
  const w = await svc.build({ scope: "waiting" });
  assert.deepEqual(w.copies.flatMap((c) => c.ids), ["t2"]);
  assert.deepEqual(w.held, ["t3"], "the private one is reported, never copied");
  const all = await svc.build({ scope: "all" });
  assert.deepEqual(all.copies.flatMap((c) => c.ids), ["t3", "t1", "t2"].filter((i) => i !== "t3"));
  await assert.rejects(svc.build({ scope: "category", category: "9" }), /No design task matches/);
  const only = make([task("t3")], { leaks: () => true });
  await assert.rejects(only.svc.build({ scope: "all" }), /private/);
});

test("build: a long selection is split and every copy carries the rules once", async () => {
  const { svc } = make(Array.from({ length: 9 }, (_, i) => task(`t${i + 1}`)));
  const b = await svc.build({ scope: "all" });
  assert.equal(b.copies.length, 3);
  assert.equal(b.matched, 9);
  for (const c of b.copies) assert.equal(c.text.split("KesherAI design rules (follow them exactly").length - 1, 1);
});

test("markAsked: marks only live ids with the clock, and drops stale marks", async () => {
  const { svc, store } = make([task("t1"), task("t2")], { marks: { gone: "old", t1: "older" } });
  assert.equal(await svc.markAsked(["t1", "nope", "bad id"]), 1);
  assert.deepEqual(store.marks, { t1: "2026-12-05T18:00:00.000Z" });
  assert.equal((await svc.list()).rows.find((r) => r.id === "t1")!.state, "asked");
});

test("chat tool: counts as text and the surface kind; not ready is an error", async () => {
  const { svc } = make([task("t1", { category: "3" }), task("t2", { category: "0a" })], { marks: { t1: "x" } });
  const text = designBatchText(await svc.list());
  assert.match(text, /2 design task\(s\).*1 waiting, 1 already copied/);
  const [tool] = designBatchTools({ list: () => svc.list(), now: () => 7 });
  const r = await tool!.run({}, {} as never);
  assert.deepEqual(r.surface, { kind: "design-batch", data: { at: 7 } });
  const off = await designBatchTools({ list: () => undefined })[0]!.run({}, {} as never);
  assert.equal(off.isError, true);
  assert.match(designBatchText({ rows: [], categories: [] }), /No design task waits/);
});
