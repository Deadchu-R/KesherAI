import assert from "node:assert/strict";
import { test } from "node:test";
import { GeminiBatches, type GeminiBatchDeps } from "./gemini-batch.js";
import { geminiBatchText, geminiBatchTools } from "./gemini-batch-tool.js";
import type { DesignQueueTask } from "./design-queue.js";

const task = (id: string, over: Partial<DesignQueueTask> = {}): DesignQueueTask => ({ id, title: `עיצוב: מסך ${id}`, goal: `Design the screen "Screen ${id}" as a board`, kind: "design", status: "queued", ...over });
const NOW = Date.UTC(2026, 11, 5, 18);

function make(tasks: DesignQueueTask[], o: Partial<GeminiBatchDeps> & { marks?: Record<string, string> } = {}) {
  const store = { marks: { ...(o.marks ?? {}) } as Record<string, string>, sent: [] as number[] };
  const { marks: _m, ...rest } = o;
  const svc = new GeminiBatches({ source: async () => ({ tasks, proposals: [] }), leaks: () => false, load: async () => ({ ...store.marks }), save: async (m) => void (store.marks = m), markResearch: async (ids) => (store.sent.push(...ids), ids.length), now: () => NOW, ...rest });
  return { svc, store };
}

const research = async () => ({
  items: [
    { id: 12, title: "KesherAI#12 Quotas", category: "10", deep: false, prompt: "Research topic: Quotas" },
    { id: 13, title: "KesherAI#13 Market", category: "8", deep: true, prompt: "KesherAI#13 Market\n\nResearch topic: Market\n\nOutput rule: x" },
  ],
  context: "KesherAI is an app.",
  rule: "Write a report.",
});
const code = async () => ({ codes: [{ id: "c1", title: "KesherAI-C#c1 Fix chip", prompt: "KesherAI code task c1: Fix chip" }] });

test("list: designs, research, deep and code in one list with kinds, categories, asked state and held rows", async () => {
  const { svc } = make([task("t1", { category: "3" }), task("t2", { category: "0a" }), task("t4", { status: "running" }), { id: "c1", title: "Fix chip", kind: "code", status: "waiting", category: "2" } as DesignQueueTask], { research, code, leaks: (t) => t.includes("Screen t1"), marks: { "design:t2": "2026-12-05T10:00:00.000Z" } });
  const l = await svc.list();
  assert.deepEqual(l.rows.map((r) => [r.key, r.category, r.state, !!r.held]), [["design:t2", "0a", "asked", false], ["design:t1", "3", "waiting", true], ["research:12", "10", "waiting", false], ["deep:13", "8", "waiting", false], ["code:c1", "2", "waiting", false]]);
  assert.deepEqual(l.kinds, { design: 2, research: 1, deep: 1, code: 1 });
  assert.equal(l.rows[2]!.title, "Quotas");
});

test("build: a mixed selection is one prompt with each kind's rules once; waiting skips asked; held are reported", async () => {
  const { svc } = make([task("t1", { category: "3" }), task("t2", { category: "3" })], { research, code, marks: { "design:t1": "x" }, leaks: (t) => t.includes("Screen t2") });
  const b = await svc.build({ scope: "waiting" });
  assert.deepEqual(b.copies.flatMap((c) => c.ids), ["research:12", "deep:13", "code:c1"]);
  assert.deepEqual(b.held, ["design:t2"]);
  assert.deepEqual(b.kinds, { research: 1, deep: 1, code: 1 });
  const t = b.copies[0]!.text;
  assert.match(t, /2\. ## KesherAI#13 deep: Market/);
  assert.match(t, /Context: KesherAI is an app\./);
  assert.match(t, /kesher_submit_research/);
  assert.match(t, /kesher_submit_code/);
  assert.equal(t.split("KesherAI code rules").length - 1, 1);
  const only = await svc.build({ kinds: ["code"] });
  assert.deepEqual(only.copies.flatMap((c) => c.ids), ["code:c1"]);
  await assert.rejects(svc.build({ ids: ["design:nope"] }), /Nothing matches/);
});

test("build: a long mixed selection is split and every copy carries its kinds' rules once", async () => {
  const { svc } = make(Array.from({ length: 9 }, (_, i) => task(`t${i + 1}`)), { research });
  const b = await svc.build({ scope: "all" });
  assert.equal(b.copies.length, 3);
  assert.equal(b.matched, 11);
  for (const c of b.copies) assert.equal(c.text.split("KesherAI design rules (follow them exactly").length - 1, 1);
});

test("markAsked: designs get the clock, research goes to the reader, stale marks and unknown keys are dropped", async () => {
  const { svc, store } = make([task("t1"), task("t2")], { research, marks: { "design:gone": "old", "design:t1": "older" } });
  assert.equal(await svc.markAsked(["design:t1", "research:12", "design:nope", "bad id", "code:zz"]), 2);
  assert.deepEqual(store.marks, { "design:t1": "2026-12-05T18:00:00.000Z" });
  assert.deepEqual(store.sent, [12]);
});

test("chat tool: counts per kind as text and the surface kind; not ready is an error", async () => {
  const { svc } = make([task("t1", { category: "3" })], { research, code, marks: { "design:t1": "x" } });
  const text = geminiBatchText(await svc.list());
  assert.match(text, /4 task\(s\) can go to Gemini: 3 waiting, 1 already copied/);
  assert.match(text, /By kind: design 1, research 1, deep 1, code 1/);
  const [tool] = geminiBatchTools({ list: () => svc.list(), now: () => 7 });
  const r = await tool!.run({}, {} as never);
  assert.deepEqual(r.surface, { kind: "gemini-batch", data: { at: 7 } });
  assert.equal((await geminiBatchTools({ list: () => undefined })[0]!.run({}, {} as never)).isError, true);
  assert.match(geminiBatchText({ rows: [], categories: [], kinds: {} }), /Nothing waits/);
});
