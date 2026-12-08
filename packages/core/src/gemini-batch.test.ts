import assert from "node:assert/strict";
import { test } from "node:test";
import { GeminiBatches, type GeminiBatchDeps, type GeminiBatchSaved } from "./gemini-batch.js";
import { geminiBatchText, geminiBatchTools } from "./gemini-batch-tool.js";
import type { DesignQueueTask } from "./design-queue.js";
import { GEM_POINTER, type GeminiBatchLimits } from "@kesher/shared";

const task = (id: string, over: Partial<DesignQueueTask> = {}): DesignQueueTask => ({ id, title: `עיצוב: מסך ${id}`, goal: `Design the screen "Screen ${id}" as a board`, kind: "design", status: "queued", ...over });
const NOW = Date.UTC(2026, 11, 5, 18);

/**
 * The service over an in-memory store. The tests from before the size budget (7.12) keep the old wide copy
 * (`chars` 60,000) so they test the count split; pass `chars: 0` for the real default budget.
 */
function make(tasks: DesignQueueTask[], o: Partial<GeminiBatchDeps> & { marks?: GeminiBatchSaved["marks"]; limits?: Partial<GeminiBatchLimits>; chars?: number } = {}) {
  const chars = o.chars ?? 60_000;
  const limits = { ...(o.limits ?? {}), ...(chars ? { copyChars: chars } : {}) };
  const store = { state: { marks: { ...(o.marks ?? {}) }, ...(Object.keys(limits).length ? { limits } : {}) } as GeminiBatchSaved, sent: [] as number[], back: [] as number[] };
  const { marks: _m, limits: _l, chars: _c, ...rest } = o;
  const svc = new GeminiBatches({ source: async () => ({ tasks, proposals: [] }), leaks: () => false, load: async () => JSON.parse(JSON.stringify(store.state)) as GeminiBatchSaved, save: async (st) => void (store.state = st), markResearch: async (ids) => (store.sent.push(...ids), ids.length), unmarkResearch: async (ids) => (store.back.push(...ids), ids.length), now: () => NOW, ...rest });
  return { svc, store };
}

const research = async () => ({
  items: [
    { id: 12, title: "KesherAI#12 Quotas", category: "10", deep: false, prompt: "Research topic: Quotas" },
    { id: 13, title: "KesherAI#13 Market", category: "8", deep: true, sentAt: Date.UTC(2026, 11, 5, 17), prompt: "KesherAI#13 Market\n\nResearch topic: Market\n\nOutput rule: x" },
  ],
  context: "KesherAI is an app.",
  rule: "Write a report.",
});
const code = async () => ({ codes: [{ id: "c1", title: "KesherAI-C#c1 Fix chip", prompt: "KesherAI code task c1: Fix chip" }] });

test("list: designs, research, deep and code in one list with kinds, categories, asked state and held rows", async () => {
  const { svc } = make([task("t1", { category: "3" }), task("t2", { category: "0a" }), task("t4", { status: "running" }), { id: "c1", title: "Fix chip", kind: "code", status: "waiting", category: "2" } as DesignQueueTask], { research, code, leaks: (t) => t.includes("Screen t1"), marks: { "design:t2": { at: "2026-12-05T10:00:00.000Z" } } });
  const l = await svc.list();
  assert.deepEqual(l.rows.map((r) => [r.key, r.category, r.state, !!r.held]), [["design:t2", "0a", "sent", false], ["design:t1", "3", "waiting", true], ["research:12", "10", "waiting", false], ["deep:13", "8", "sent", false], ["code:c1", "2", "waiting", false]]);
  assert.deepEqual(l.kinds, { design: 1, research: 1, code: 1 }, "counts are of the waiting items");
  assert.equal(l.rows[3]!.sentAt, "2026-12-05T17:00:00.000Z", "research keeps the reader's own sent time");
  assert.deepEqual([l.used, l.limits], [2, { maxInFlight: 10, perCopy: 10, copyChars: 60_000 }], "ten per copy by default");
  assert.equal(l.rows[2]!.title, "Quotas");
});

test("build: a mixed selection is one prompt with each kind's rules once; waiting skips asked; held are reported", async () => {
  const { svc } = make([task("t1", { category: "3" }), task("t2", { category: "3" })], { research, code, marks: { "design:t1": { at: "x" } }, leaks: (t) => t.includes("Screen t2") });
  const b = await svc.build({ scope: "waiting" });
  assert.deepEqual(b.copies.flatMap((c) => c.ids), ["research:12", "code:c1"], "deep:13 is already at Gemini");
  assert.deepEqual(b.held, ["design:t2"]);
  assert.deepEqual(b.kinds, { research: 1, code: 1 });
  const t = b.copies[0]!.text;
  assert.match(t, /1\. ## KesherAI#12 research: Quotas/);
  assert.match(t, /Context: KesherAI is an app\./);
  assert.match(t, /kesher_submit_research/);
  assert.match(t, /kesher_submit_code/);
  assert.equal(t.split("KesherAI code rules").length - 1, 1);
  const again = await svc.build({ ids: ["deep:13"] });
  assert.match(again.copies[0]!.text, /## KesherAI#13 deep: Market/, "copy again by key");
  assert.match(again.copies[0]!.text, /Step 2 goes through a regular Gemini chat with the KesherAI connector on, not the Deep Research chat/, "the step 2 rule rides with deep items");
  const only = await svc.build({ kinds: ["code"] });
  assert.deepEqual(only.copies.flatMap((c) => c.ids), ["code:c1"]);
  await assert.rejects(svc.build({ ids: ["design:nope"] }), /Nothing matches/);
});

test("build: a long mixed selection is split and every copy carries its kinds' rules once", async () => {
  const { svc } = make(Array.from({ length: 9 }, (_, i) => task(`t${i + 1}`)), { research, limits: { maxInFlight: 20, perCopy: 5 } });
  const b = await svc.build({ scope: "all" });
  assert.equal(b.copies.length, 2);
  assert.equal(b.matched, 10, "deep:13 is already at Gemini");
  for (const c of b.copies) assert.equal(c.text.split("KesherAI design rules (follow them exactly").length - 1, 1);
});

test("state: sent gets the clock and goes to the reader; waiting clears; done hides; stale marks and unknown keys are dropped", async () => {
  const { svc, store } = make([task("t1"), task("t2")], { research, marks: { "design:gone": { at: "old" }, "design:t1": { at: "older" } } });
  assert.equal(await svc.setState(["design:t1", "research:12", "design:nope", "bad id", "code:zz"], "sent"), 2);
  assert.deepEqual(store.state.marks, { "design:t1": { at: "2026-12-05T18:00:00.000Z", copied: true, title: "Screen t1", category: "future" }, "research:12": { at: "2026-12-05T18:00:00.000Z", copied: true, title: "Quotas", category: "10" } }, "the mark keeps the row's title and category, and awaits Gemini's claim");
  assert.deepEqual(store.sent, [12]);
  assert.equal(await svc.setState(["research:12"], "waiting"), 1);
  assert.deepEqual(store.back, [12]);
  assert.equal("research:12" in store.state.marks, false);
  await svc.setState(["design:t1"], "done");
  assert.equal((await svc.list()).rows.some((r) => r.key === "design:t1"), false, "done is hidden");
});

test("limits: the cap on items at Gemini blocks a build that would pass it; copy again costs no slot; raising it is one call", async () => {
  const tasks = [task("t1"), task("t2"), task("t3")];
  const { svc } = make(tasks, { marks: { "design:t1": { at: "x" } }, limits: { maxInFlight: 2, perCopy: 4 } });
  assert.deepEqual([(await svc.list()).used, (await svc.list()).limits.maxInFlight], [1, 2]);
  await assert.rejects(svc.build({ ids: ["design:t2", "design:t3"] }), /Only 1 of 2 slots at Gemini are free, and 2 were picked/);
  assert.equal((await svc.build({ ids: ["design:t2"] })).matched, 1);
  assert.equal((await svc.build({ ids: ["design:t1"] })).matched, 1, "copy again of what is already at Gemini");
  assert.deepEqual(await svc.setLimits({ maxInFlight: 12 }), { maxInFlight: 12, perCopy: 10, copyChars: 60_000 }, "the old default of 4 becomes 10");
  assert.equal((await svc.build({ ids: ["design:t2", "design:t3"] })).matched, 2);
  assert.equal((await svc.setLimits({ perCopy: 2 })).perCopy, 2);
  assert.deepEqual((await svc.build({ ids: ["design:t1", "design:t2", "design:t3"] })).copies.map((c) => c.ids.length), [2, 1], "the per-copy limit is the owner's");
});

test("ten per copy: one copy of 10 marks all 10 and takes all 10 slots; the next build is refused", async () => {
  const tasks = Array.from({ length: 12 }, (_, i) => task(`t${i + 1}`));
  const { svc } = make(tasks);
  const keys = tasks.slice(0, 10).map((t) => `design:${t.id}`);
  const b = await svc.build({ ids: keys });
  assert.deepEqual([b.copies.length, b.copies[0]!.ids.length, b.copies[0]!.total], [1, 10, 1], "ten designs fit one copy");
  assert.equal(await svc.setState(b.copies[0]!.ids, "sent"), 10);
  const l = await svc.list();
  assert.deepEqual([l.used, l.rows.filter((r) => r.state === "waiting").length], [10, 2]);
  await assert.rejects(svc.build({ scope: "waiting" }), /Only 0 of 10 slots/);
});

test("in flight until answered: a sent item its source stops offering keeps its slot until its answer is seen", async () => {
  const at = new Date(NOW - 3600_000).toISOString();
  const tasks = [task("t1"), { id: "c1", title: "Fix chip", kind: "code", status: "waiting" } as DesignQueueTask];
  const proposals: Array<{ id: string; title: string; screen: string; kind: "new"; state: string; taskId?: string }> = [];
  let done: number[] = [];
  let failing = false;
  const { svc, store } = make(tasks, {
    // The research left the source (Gemini scheduled it), the code queue is empty (today's cap), the design task was taken.
    source: async () => ({ tasks, proposals }),
    research: async () => (failing ? Promise.reject(new Error("reader down")) : { items: [], context: "c", rule: "r" }),
    researchDone: async () => (failing ? Promise.reject(new Error("reader down")) : done),
    marks: { "research:20": { at, title: "Quotas", category: "10" }, "code:c1": { at }, "design:t1": { at }, "design:t9": { at }, "deep:21": { at: new Date(NOW - 49 * 3600_000).toISOString() } },
  });
  const l = await svc.list();
  assert.deepEqual(l.rows.filter((r) => r.state === "sent").map((r) => r.key).sort(), ["code:c1", "design:t1", "research:20"], "t9 is gone and deep:21 is past the time limit");
  assert.equal(l.used, 3);
  assert.deepEqual([l.rows.find((r) => r.key === "research:20")!.title, l.rows.find((r) => r.key === "research:20")!.category], ["Quotas", "10"]);
  failing = true;
  await svc.setState(["design:t1"], "sent");
  assert.equal("research:20" in store.state.marks, true, "a failing reader never frees a slot");
  failing = false;
  done = [20];
  proposals.push({ id: "p1", title: "x", screen: "Screen t1", kind: "new", state: "new", taskId: "t1" });
  tasks[1] = { ...tasks[1]!, status: "done" };
  await svc.setState([], "sent");
  assert.deepEqual(Object.keys(store.state.marks), [], "report saved, proposal in, code task done: every slot is free");
  assert.equal((await svc.list()).used, 0);
});

test("ten design tasks with long goals (6.12 bug): ONE copy holds all ten; a saved low 'Most per copy' splits and says so", async () => {
  const goal = (i: number) => `Design the screen "Screen ${i}" as a board. ${"A long research finding with many details. ".repeat(150)}`;
  const tasks = Array.from({ length: 10 }, (_, i) => task(`t${i}`, { title: `עיצוב: ${"כותרת ארוכה ".repeat(60)}${i}`, goal: goal(i) }));
  const keys = tasks.map((t) => `design:${t.id}`);
  const logs: string[] = [];
  const full = await make(tasks, { limits: { maxInFlight: 20, perCopy: 10 }, log: (l) => logs.push(l) }).svc.build({ ids: keys });
  assert.deepEqual([full.copies.length, full.copies[0]!.ids, full.perCopy], [1, keys, 10], "all ten in one copy");
  assert.match(logs[0]!, /^\[perf\] gemini-batch build items=10 chars=(\d+) copies=1 ms=\d+$/);
  assert.equal(Number(/chars=(\d+)/.exec(logs[0]!)![1]), full.copies[0]!.chars);
  // A value saved on the PC below the default (never mapped like the old default of 4) is kept, and the build reports it.
  const { svc } = make(tasks, { limits: { maxInFlight: 20, perCopy: 3 } });
  assert.equal((await svc.list()).limits.perCopy, 3);
  const low = await svc.build({ ids: keys });
  assert.deepEqual([low.copies.map((c) => c.ids.length), low.perCopy], [[3, 3, 3, 1], 3], "split by the saved count, nothing left out");
  assert.deepEqual(low.copies.flatMap((c) => c.ids), keys);
  assert.deepEqual(await svc.setLimits({ perCopy: 10 }), { maxInFlight: 20, perCopy: 10, copyChars: 60_000 }, "one tap back to ten");
  assert.equal((await svc.build({ ids: keys })).copies.length, 1);
});

test("design tasks for Antigravity (waiting-run on the hub): copying 10 marks exactly those 10 as in progress, the rest stay waiting", async () => {
  // The hub's "waiting-run" is the PC's "waiting" (or "deferred-quota") with runBy antigravity (hub-client.ts).
  const ids = [...Array.from({ length: 10 }, (_, i) => `r-20261206-${89 + i}`), ...Array.from({ length: 5 }, (_, i) => `r-20261206-${143 + i}`)];
  const tasks = ids.map((id, i) => task(id, { status: i < 10 ? "waiting" : "deferred-quota", runBy: "antigravity", category: "3" } as Partial<DesignQueueTask>));
  const logs: string[] = [];
  const { svc, store } = make(tasks, { limits: { maxInFlight: 20, perCopy: 10 }, log: (l) => logs.push(l) });
  const before = await svc.list();
  assert.equal(before.kinds.design, 15, "every one of them is offered");
  const pick = ids.slice(0, 10).map((id) => `design:${id}`);
  const b = await svc.build({ ids: pick });
  assert.deepEqual([b.copies.length, b.copies[0]!.ids], [1, pick], "ten per copy: one copy");
  assert.match(logs[0]!, /^\[perf\] gemini-batch build items=10 chars=\d+ copies=1 ms=\d+$/);
  assert.equal(await svc.setState(b.copies[0]!.ids, "sent"), 10);
  assert.deepEqual(Object.keys(store.state.marks).sort(), [...pick].sort());
  const after = await svc.list();
  assert.deepEqual(after.rows.filter((r) => r.state === "sent").map((r) => r.key), pick, "exactly the copied items are in progress");
  assert.ok(after.rows.filter((r) => r.state === "sent").every((r) => r.sentAt === new Date(NOW).toISOString()));
  assert.deepEqual([after.used, after.kinds.design, after.categories], [10, 5, [{ id: "3", count: 5 }]], "the counters follow at once");
  // The next "only waiting" copy takes the other five, never the ones in progress.
  assert.deepEqual((await svc.build({ kinds: ["design"], scope: "waiting" })).copies[0]!.ids, ids.slice(10).map((id) => `design:${id}`));
});

test("one press reads the slow sources once: build, mark and list share them while fresh; a failed read is not kept", async () => {
  let reads = 0;
  let codeReads = 0;
  let now = NOW;
  let fail = false;
  const { svc } = make([task("t1"), task("t2")], {
    cacheMs: 5000,
    now: () => now,
    source: async () => {
      reads++;
      if (fail) throw new Error("inbox busy");
      return { tasks: [task("t1"), task("t2")], proposals: [] };
    },
    code: async () => (codeReads++, { codes: [] }),
  });
  const [a, b2] = await Promise.all([svc.list(), svc.list()]);
  assert.equal(a.rows.length + b2.rows.length, 4);
  await svc.build({ ids: ["design:t1"] });
  await svc.setState(["design:t1"], "sent");
  assert.equal((await svc.list()).used, 1, "the mark shows although the sources came from the cache");
  assert.deepEqual([reads, codeReads], [1, 1]);
  now += 6000;
  fail = true;
  await assert.rejects(svc.list(), /inbox busy/);
  fail = false;
  assert.equal((await svc.list()).used, 1);
  assert.equal(reads, 3, "the failed read was read again");
});

test("limits: a per-copy limit the owner saved himself is kept", async () => {
  const { svc, store } = make([task("t1")], { limits: { maxInFlight: 10, perCopy: 4 } });
  store.state.limitsVersion = 2;
  assert.equal((await svc.limits()).perCopy, 4);
});

test("chat tool: counts per kind as text and the surface kind; not ready is an error", async () => {
  const { svc } = make([task("t1", { category: "3" })], { research, code, marks: { "design:t1": { at: "x" } } });
  const text = geminiBatchText(await svc.list());
  assert.match(text, /4 task\(s\) for Gemini: 2 waiting, 2 in progress at Gemini \(2 claimed by Gemini, 0 copied and awaiting its claim; 2 of 10 slots used\)/);
  assert.match(text, /By kind: research 1, code 1/);
  const [tool] = geminiBatchTools({ list: () => svc.list(), now: () => 7 });
  const r = await tool!.run({}, {} as never);
  assert.deepEqual(r.surface, { kind: "gemini-batch", data: { at: 7 } });
  assert.equal((await geminiBatchTools({ list: () => undefined })[0]!.run({}, {} as never)).isError, true);
  assert.match(geminiBatchText({ rows: [], categories: [], kinds: {}, limits: { maxInFlight: 10, perCopy: 4 }, used: 0 }), /Nothing waits/);
});

test("handshake: a copy is 'sent, unconfirmed'; Gemini's claim makes it claimed; another copy is refused; repeats change nothing", async () => {
  const { svc, store } = make([task("t1"), task("t2"), task("t3")]);
  await svc.setState(["design:t1", "design:t2"], "sent");
  let l = await svc.list();
  assert.deepEqual(l.rows.filter((r) => r.state === "sent").map((r) => [r.key, r.claim]), [["design:t1", "unconfirmed"], ["design:t2", "unconfirmed"]]);
  const r = await svc.claim({ ids: ["design:t1", "design:t3"], copy: "abc-1", plan: "one board" });
  assert.deepEqual(r, { accepted: ["design:t1"], taken: [], unknown: ["design:t3"] }, "an item never copied is not offered");
  assert.equal(store.state.marks["design:t1"]!.by, "gemini");
  assert.equal(store.state.marks["design:t1"]!.copied, undefined);
  assert.deepEqual(await svc.claim({ ids: ["design:t1"], copy: "abc-1" }), { accepted: ["design:t1"], taken: [], unknown: [] }, "the same copy again: accepted, idempotent");
  assert.deepEqual(await svc.claim({ ids: ["design:t1"], copy: "xyz-2" }), { accepted: [], taken: ["design:t1"], unknown: [] }, "another copy cannot take it twice");
  l = await svc.list();
  assert.deepEqual(l.rows.filter((x) => x.state === "sent").map((x) => [x.key, x.claim]), [["design:t1", "claimed"], ["design:t2", "unconfirmed"]]);
  // Copying a claimed item again keeps its claim.
  await svc.setState(["design:t1"], "sent");
  assert.equal(store.state.marks["design:t1"]!.claimedAt !== undefined, true);
});

test("handshake: two copies claiming the same item at the same moment: only one gets it, no write is lost", async () => {
  const { svc, store } = make([task("t1"), task("t2")]);
  await svc.setState(["design:t1", "design:t2"], "sent");
  // A slow store: without the write chain both claims read the same marks before either saves.
  const load = async () => (await new Promise((r) => setTimeout(r, 5)), JSON.parse(JSON.stringify(store.state)) as GeminiBatchSaved);
  const slow = new GeminiBatches({ source: async () => ({ tasks: [task("t1"), task("t2")], proposals: [] }), leaks: () => false, load, save: async (st) => void (store.state = st), now: () => NOW });
  const [a, b, c] = await Promise.all([slow.claim({ ids: ["design:t1"], copy: "a-1" }), slow.claim({ ids: ["design:t1"], copy: "b-2" }), slow.finish({ ids: ["design:t2"] })]);
  assert.deepEqual([a.accepted, b.taken], [["design:t1"], ["design:t1"]]);
  assert.deepEqual(c.matched, ["design:t2"]);
  assert.equal(store.state.marks["design:t1"]!.copy, "a-1");
  assert.equal(store.state.marks["design:t2"]!.done, true, "the done call's write is kept");
  void svc;
});

test("handshake: an unclaimed copy is offered again after the claim window; a claimed one keeps its slot; a late claim still works", async () => {
  let now = NOW;
  const { svc } = make([task("t1"), task("t2")], { now: () => now });
  await svc.setState(["design:t1", "design:t2"], "sent");
  await svc.claim({ ids: ["design:t2"], copy: "a-1" });
  now += 31 * 60_000;
  const l = await svc.list();
  assert.deepEqual(l.rows.map((r) => [r.key, r.state, r.claim]), [["design:t1", "waiting", "unconfirmed"], ["design:t2", "sent", "claimed"]]);
  assert.equal(l.used, 1, "the stale copy holds no slot");
  const b = await svc.build({ scope: "waiting" });
  assert.deepEqual(b.copies.flatMap((c) => c.ids), ["design:t1"], "only the unclaimed one is offered again");
  assert.match(b.copies[0]!.copyId ?? "", /^[a-z0-9]+-1$/);
  assert.match(b.copies[0]!.text, /kesher_batch_claim/);
  assert.deepEqual((await svc.claim({ ids: ["design:t1"], copy: "a-1" })).accepted, ["design:t1"], "a late claim from the first chat still counts");
});

test("handshake: done moves claimed items out of progress; repeats say 'already'; unknown keys are unmatched", async () => {
  const { svc } = make([task("t1"), task("t2")]);
  await svc.setState(["design:t1"], "sent");
  await svc.claim({ ids: ["design:t1"], copy: "a-1" });
  assert.deepEqual(await svc.finish({ ids: ["design:t1", "design:t9"], copy: "a-1" }), { matched: ["design:t1"], already: [], unmatched: ["design:t9"], mismatched: [] });
  assert.deepEqual(await svc.finish({ ids: ["design:t1"], copy: "a-1" }), { matched: [], already: ["design:t1"], unmatched: [], mismatched: [] });
  const l = await svc.list();
  assert.deepEqual(l.rows.map((r) => [r.key, r.state]), [["design:t2", "waiting"]], "done is hidden until its answer arrives");
  assert.deepEqual(await svc.claim({ ids: ["design:t1"], copy: "a-1" }), { accepted: [], taken: [], unknown: ["design:t1"] }, "a done item cannot be claimed");
});

test("handshake: only the claiming copy and provider may finish an item; others are refused and the item stays in progress", async () => {
  const { svc, store } = make([task("t1"), task("t2"), task("t3")]);
  await svc.setState(["design:t1", "design:t2", "design:t3"], "sent");
  await svc.claim({ ids: ["design:t1", "design:t2"], copy: "a-1" });
  await svc.claim({ ids: ["design:t3"], copy: "b-1", by: "opencode" });
  assert.equal(store.state.marks["design:t3"]!.by, "opencode");
  assert.deepEqual(await svc.finish({ ids: ["design:t1"], copy: "b-2" }), { matched: [], already: [], unmatched: [], mismatched: ["design:t1"] }, "another copy");
  assert.deepEqual((await svc.finish({ ids: ["design:t2"] })).mismatched, ["design:t2"], "no copy id given");
  assert.deepEqual((await svc.finish({ ids: ["design:t3"], copy: "b-1" })).mismatched, ["design:t3"], "another provider (default gemini)");
  assert.deepEqual((await svc.finish({ ids: ["design:t3"], copy: "b-1", by: "opencode" })).matched, ["design:t3"]);
  assert.equal(store.state.marks["design:t1"]!.done, undefined);
  assert.deepEqual((await svc.finish({ ids: ["design:t1", "design:t2"], copy: "a-1" })).matched, ["design:t1", "design:t2"]);
});

test("build: keys asked by name keep the asked order (the automatic list's priority)", async () => {
  const { svc } = make([task("t1"), task("t2"), task("t3")]);
  const b = await svc.build({ ids: ["design:t3", "design:t1"] });
  assert.deepEqual(b.copies[0]!.ids, ["design:t3", "design:t1"]);
});

test("order: the ↑ / ↓ order is saved on the PC, read back with the list (only keys still waiting), and checked", async () => {
  const { svc, store } = make([task("t1"), task("t2"), task("t3")], { marks: { "design:t3": { at: "x" } } });
  assert.deepEqual((await svc.list()).order, [], "none saved yet");
  assert.deepEqual(await svc.setOrder(["design:t2", "design:t1", "design:t2", "design:t3", "design:gone"]), ["design:t2", "design:t1", "design:t3", "design:gone"], "each key once");
  assert.deepEqual((await svc.list()).order, ["design:t2", "design:t1"], "a sent or vanished key is not shown");
  assert.equal(await svc.setOrder("design:t1"), undefined);
  assert.equal(await svc.setOrder(["../etc"]), undefined);
  assert.equal(await svc.setOrder(Array.from({ length: 2001 }, (_, i) => `design:t${i}`)), undefined);
  await svc.setState(["design:t1"], "sent");
  assert.deepEqual(store.state.order, ["design:t2", "design:t1", "design:t3", "design:gone"], "other saves keep the order");
});

test("size budget (7.12 bug: a 26,000-character batch was cut at ~7,500): the default 7,000 splits; an old saved file gets it; it is a setting", async () => {
  const tasks = Array.from({ length: 12 }, (_, i) => task(`t${i + 1}`, { goal: `Design the screen "Screen ${i + 1}" as a board. ${"detail ".repeat(200)}` }));
  const { svc, store } = make(tasks, { chars: 0, limits: { maxInFlight: 20, perCopy: 12 } });
  assert.equal((await svc.limits()).copyChars, 7_000, "an older saved file without a budget gets the default");
  const b = await svc.build({ scope: "all" });
  assert.equal(b.maxChars, 7_000);
  assert.equal(b.gem, false);
  assert.deepEqual(b.copies.flatMap((c) => c.ids), tasks.map((t) => `design:${t.id}`), "every task in exactly one copy, in order");
  // Without a Gem the design rules (~6,400 characters) come in each copy, so a copy holds one task and may pass the budget, whole.
  for (const c of b.copies) assert.ok(c.chars <= 7_000 || (c.ids.length === 1 && c.over), `${c.ids} within the budget or alone`);
  assert.deepEqual(await svc.setLimits({ copyChars: 12_345 }), { maxInFlight: 20, perCopy: 12, copyChars: 12_345 });
  assert.equal((await svc.setLimits({ copyChars: 5 })).copyChars, 2_000, "clamped to the smallest budget");
  assert.equal(store.state.limits?.copyChars, 2_000);
});

test("Gem instructions: the rules once for a Gem; once set up copies carry one pointer line and fit the budget; a changed text falls back", async () => {
  const tasks = Array.from({ length: 12 }, (_, i) => task(`t${i + 1}`));
  let ctx = "KesherAI is an app.";
  const { svc, store } = make(tasks, { chars: 0, limits: { maxInFlight: 20, perCopy: 12 }, research: async () => ({ ...(await research()), context: ctx }) });
  const g = await svc.gem();
  assert.equal(g.setUp, false);
  assert.match(g.text, /Rules for the KesherAI design tasks/);
  assert.match(g.text, /Context: KesherAI is an app\./, "research's rules too");
  const full = await svc.build({ kinds: ["design"] });
  assert.ok(full.copies.length > 3, "with the rules in each copy the 12 designs need many copies");
  assert.equal((await svc.setGem(true)).setUp, true);
  assert.ok(store.state.gem);
  const slim = await svc.build({ kinds: ["design"] });
  assert.equal(slim.gem, true);
  assert.ok(slim.copies.length < full.copies.length, `${slim.copies.length} < ${full.copies.length}`);
  for (const c of slim.copies) {
    assert.ok(c.chars <= 7_000, `${c.chars}`);
    assert.ok(c.text.includes(GEM_POINTER));
    assert.doesNotMatch(c.text, /Rules for the design tasks below/);
  }
  assert.deepEqual(slim.copies.flatMap((c) => c.ids), tasks.map((t) => `design:${t.id}`), "no task dropped");
  // The rules changed (here research's context): the mark is stale and copies carry the full rules again.
  ctx = "KesherAI is a desktop app.";
  const st = await svc.gem();
  assert.deepEqual([st.setUp, st.stale], [false, true]);
  assert.equal((await svc.build({ ids: ["design:t1"] })).gem, false);
  assert.equal((await svc.setGem(false)).setUp, false);
  assert.equal(store.state.gem, undefined);
});

test("Gem instructions: private rules are never shown", async () => {
  const { svc } = make([task("t1")], { leaks: (t) => t.includes("Rules for the KesherAI design tasks") });
  await assert.rejects(svc.gem(), /private/);
});

test("modes: connector by default with a paired hub; the clipboard holds a short prompt, the whole copy is fetched in parts", async () => {
  const tasks = Array.from({ length: 12 }, (_, i) => task(`t${i + 1}`, { goal: `Design the screen "Screen ${i + 1}" as a board. ${"detail ".repeat(300)}` }));
  const { svc, store } = make(tasks, { chars: 0, research, limits: { maxInFlight: 30, perCopy: 12 }, hubUrl: () => "https://hub.example" });
  const l = await svc.list();
  assert.deepEqual([l.mode, l.remote], ["connector", true]);
  const b = await svc.build({ scope: "all" });
  assert.equal(b.mode, "connector");
  const fetched = b.copies.filter((c) => c.via === "connector");
  assert.equal(fetched.length, 2, "twelve designs and a research at twelve per copy: two fetched copies, not twelve");
  assert.ok(fetched.every((x) => x.chars < 800));
  const c = fetched[0]!;
  assert.ok(c.chars < 800 && c.fullChars! > 20_000, `${c.chars} / ${c.fullChars}`);
  assert.match(c.text, new RegExp(`kesher_batch_get with copy "${c.copyId}" and part 1, then parts 2 to ${c.parts}`));
  assert.deepEqual(b.pasted, [], "deep:13 is already at Gemini, so nothing is pasted");
  // The fetch: every part in order gives back the whole copy, rules included.
  const parts: string[] = [];
  for (let p = 1; p <= c.parts!; p++) {
    const g = await svc.get({ copy: c.copyId!, part: p });
    assert.ok(!("error" in g));
    assert.equal(g.parts, c.parts);
    parts.push(g.doc);
  }
  const whole = parts.join("");
  assert.equal(whole, store.state.published![c.copyId!]!.text);
  assert.match(whole, /Rules for the design tasks below/);
  assert.deepEqual(fetched[1]!.ids, ["research:12"]);
  assert.match(whole, /kesher_batch_claim/);
  assert.equal(store.state.published![c.copyId!]!.link, undefined, "a connector copy has no link");
  assert.ok("error" in (await svc.get({ copy: c.copyId!, part: c.parts! + 1 })));
  assert.ok("error" in (await svc.get({ copy: "zz-1", part: 1 })));
});

test("modes: Deep Research is pasted in connector mode; without a paired hub every copy is pasted text (fallback said)", async () => {
  const deepOnly = async () => ({ ...(await research()), items: [{ id: 14, title: "KesherAI#14 Landscape", category: "8", deep: true, prompt: "KesherAI#14 Landscape\n\nResearch topic: Landscape" }] });
  const { svc } = make([task("t1")], { research: deepOnly, hubUrl: () => "https://hub.example" });
  const b = await svc.build({ scope: "all" });
  assert.deepEqual(b.pasted, ["deep:14"]);
  assert.deepEqual(b.copies.map((c) => [c.ids, c.via ?? "text"]), [[["design:t1"], "connector"], [["deep:14"], "text"]]);
  assert.notEqual(b.copies[0]!.copyId, b.copies[1]!.copyId, "the two groups never share a copy id");
  const none = await make([task("t1")]).svc.build({ scope: "all" });
  assert.deepEqual([none.mode, !!none.fallback, none.copies[0]!.via], ["text", true, undefined]);
});

test("link mode: a random link per copy; security tasks are pasted; the link serves for 24 hours or until its tasks are done", async () => {
  let now = NOW;
  const tasks = [task("t1"), task("t2", { title: "עיצוב: מסך אבטחה", goal: "Design the security settings screen" }), task("t3")];
  const { svc, store } = make(tasks, { chars: 0, hubUrl: () => "https://hub.example", randomId: () => "R".repeat(22), now: () => now });
  assert.equal(await svc.setMode("link"), "link");
  assert.equal(await svc.setMode("nope"), undefined);
  assert.equal((await svc.list()).mode, "link");
  const b = await svc.build({ scope: "all" });
  assert.equal(b.mode, "link");
  assert.deepEqual(b.pasted, ["design:t2"], "the security task never goes by link");
  const linked = b.copies.find((c) => c.via === "link")!;
  assert.deepEqual(linked.ids, ["design:t1", "design:t3"]);
  assert.match(linked.text, /https:\/\/hub\.example\/gb\/R{22}/);
  assert.ok(!Object.values(store.state.published!).some((p) => p.text.includes("מסך אבטחה")), "the security task is not published");
  const g = await svc.get({ link: "R".repeat(22), part: 1 });
  assert.ok(!("error" in g));
  assert.ok("error" in (await svc.get({ link: "S".repeat(22), part: 1 })), "an unknown link");
  // Done: every item of the copy delivered ends the link.
  await svc.setState(["design:t1", "design:t3"], "sent");
  await svc.claim({ ids: ["design:t1", "design:t3"], copy: linked.copyId! });
  await svc.finish({ ids: ["design:t1"], copy: linked.copyId! });
  assert.ok(!("error" in (await svc.get({ link: "R".repeat(22), part: 1 }))), "one item still open");
  await svc.finish({ ids: ["design:t3"], copy: linked.copyId! });
  assert.match((await svc.get({ link: "R".repeat(22), part: 1 }) as { error: string }).error, /expired or its tasks are done/);
  // 24 hours: a new copy's link stops by itself.
  await svc.setState(["design:t1", "design:t3"], "waiting");
  const again = await svc.build({ ids: ["design:t1"] });
  assert.ok(!("error" in (await svc.get({ copy: again.copies[0]!.copyId!, part: 1 }))));
  now += 24 * 3600_000 + 1;
  assert.ok("error" in (await svc.get({ copy: again.copies[0]!.copyId!, part: 1 })));
  // A private word added since: refused at the read.
  now = NOW;
  const priv = make([task("t1")], { hubUrl: () => "https://hub.example", now: () => now });
  const pb = await priv.svc.build({ scope: "all" });
  let leak = false;
  const scan = new GeminiBatches({ ...((priv.svc as unknown as { d: GeminiBatchDeps }).d), leaks: () => leak });
  leak = true;
  assert.match((await scan.get({ copy: pb.copies[0]!.copyId!, part: 1 }) as { error: string }).error, /private/);
});
