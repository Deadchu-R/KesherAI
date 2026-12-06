import assert from "node:assert/strict";
import { test } from "node:test";
import { buildGeminiBatches, cleanBatchLimits, fitSlots, codeBatchEnding, designBatchEnding, GEMINI_BATCH, batchHeading, parseBatchRequest, selectBatchRows, type GeminiBatchItem, type GeminiBatchKindText, type GeminiBatchRow } from "./gemini-batch.js";

const item = (kind: GeminiBatchItem["kind"], id: string, size = 200): GeminiBatchItem => ({ kind, id, title: kind === "design" ? `KesherAI-D#${id} מסך ${id}` : kind === "code" ? `KesherAI-C#${id} task ${id}` : `KesherAI#${id} topic ${id}`, prompt: `Brief ${id}: ${"x".repeat(size)}` });
const row = (kind: GeminiBatchRow["kind"], id: string, over: Partial<GeminiBatchRow> = {}): GeminiBatchRow => ({ key: `${kind}:${id}`, kind, id, title: id, category: "3", state: "waiting", chars: 100, ...over });
const KINDS: Partial<Record<GeminiBatchItem["kind"], GeminiBatchKindText>> = {
  design: { rules: "DESIGN-RULES", ending: designBatchEnding },
  code: { rules: "CODE-RULES", ending: codeBatchEnding },
  research: { rules: "RESEARCH-RULES", ending: (xs) => `RESEARCH-ENDING ${xs.map((x) => x.id).join(",")}` },
  deep: { rules: "", ending: () => "" },
};
const count = (t: string, s: string) => t.split(s).length - 1;

test("select: keys win and keep list order; kinds, waiting, category, all; held never", () => {
  const rows = [row("design", "a"), row("research", "7", { state: "sent" }), row("code", "c", { category: "0a" }), row("deep", "9", { held: true })];
  assert.deepEqual(selectBatchRows(rows, { scope: "all" }).map((r) => r.key), ["design:a", "code:c"], "in progress is never taken again without its key");
  assert.deepEqual(selectBatchRows(rows, { scope: "waiting" }).map((r) => r.key), ["design:a", "code:c"]);
  assert.deepEqual(selectBatchRows(rows, { scope: "category", category: "0a" }).map((r) => r.key), ["code:c"]);
  assert.deepEqual(selectBatchRows(rows, { kinds: ["research", "code"] }).map((r) => r.key), ["code:c"]);
  assert.deepEqual(selectBatchRows(rows, { ids: ["research:7"] }).map((r) => r.key), ["research:7"], "copy again by key");
  assert.deepEqual(selectBatchRows(rows, { ids: ["code:c", "design:a", "deep:9"], scope: "waiting" }).map((r) => r.key), ["design:a", "code:c"]);
  assert.deepEqual(selectBatchRows([row("design", "7"), row("research", "7")], { ids: ["research:7"] }).map((r) => r.key), ["research:7"], "same id, other kind");
});

test("one mixed copy: each kind's rules once, headings with the kind, Title and task_id, each kind's own ending", () => {
  const r = buildGeminiBatches([item("design", "t1"), item("research", "12"), item("code", "c1")], { kinds: KINDS });
  assert.equal(r.copies.length, 1);
  const t = r.copies[0]!.text;
  assert.match(t.split("\n")[0]!, /^KesherAI batch KesherAI#t1 KesherAI#12 KesherAI#c1$/);
  for (const rule of ["DESIGN-RULES", "RESEARCH-RULES", "CODE-RULES"]) assert.equal(count(t, rule), 1, rule);
  assert.match(t, /1\. ## KesherAI#t1 design: מסך t1\nTitle: KesherAI-D#t1 מסך t1\ntask_id: t1/);
  assert.match(t, /2\. ## KesherAI#12 research: topic 12\nTitle: KesherAI#12 topic 12\ntask_id: 12/);
  assert.match(t, /3\. ## KesherAI#c1 code: task c1\nTitle: KesherAI-C#c1 task c1/);
  assert.match(t, /kesher_submit_design/);
  assert.match(t, /RESEARCH-ENDING 12/);
  assert.match(t, /kesher_submit_code/);
  assert.deepEqual(r.copies[0]!.ids, ["design:t1", "research:12", "code:c1"]);
});

test("rules only for the kinds present; a copy of only research has no design rules", () => {
  const t = buildGeminiBatches([item("research", "1"), item("research", "2")], { kinds: KINDS }).copies[0]!.text;
  assert.ok(!t.includes("DESIGN-RULES") && !t.includes("CODE-RULES"));
  assert.equal(count(t, "RESEARCH-RULES"), 1);
});

test("split by count: copy k of n, each with its kinds' rules once; the order is kept", () => {
  const items = Array.from({ length: 21 }, (_, i) => item(i % 2 ? "research" : "design", `${i + 1}`));
  const r = buildGeminiBatches(items, { kinds: KINDS });
  assert.deepEqual(r.copies.map((c) => c.ids.length), [10, 10, 1], "ten per copy by default");
  assert.deepEqual(buildGeminiBatches(items, { kinds: KINDS, maxItems: 50 }).copies.map((c) => c.ids.length), [12, 9], "never more than the range's top");
  assert.deepEqual(r.copies.flatMap((c) => c.ids), items.map((i) => `${i.kind}:${i.id}`));
  r.copies.forEach((c, n) => {
    assert.match(c.text.split("\n")[0]!, new RegExp(`\\(copy ${n + 1} of 3\\)$`));
    assert.equal(count(c.text, "DESIGN-RULES"), 1);
  });
});

test("split by size: within the limit; an item bigger than a copy goes alone", () => {
  const items = [item("design", "a", 4000), item("code", "b", 4000), item("research", "c", 4000), item("design", "big", 20_000), item("code", "d", 100)];
  const r = buildGeminiBatches(items, { kinds: KINDS, maxChars: GEMINI_BATCH.minChars });
  for (const c of r.copies) assert.ok(c.ids.length === 1 || c.chars <= GEMINI_BATCH.minChars, `${c.ids} fits`);
  assert.deepEqual(r.copies.flatMap((c) => c.ids), ["design:a", "code:b", "research:c", "design:big", "code:d"]);
  assert.deepEqual(r.copies.find((c) => c.ids.includes("design:big"))!.ids, ["design:big"]);
});

test("ids: bad or repeated ids are dropped, the same id of two kinds is kept; the heading is one line", () => {
  const r = buildGeminiBatches([item("design", "ok"), { kind: "design", id: "bad id\n", title: "x", prompt: "p" }, item("design", "ok"), item("research", "ok")], { kinds: KINDS });
  assert.deepEqual(r.copies[0]!.ids, ["design:ok", "research:ok"]);
  assert.equal(batchHeading("design", "t1", "KesherAI-D#t1 a\n‏b   c"), "KesherAI#t1 design: a b c");
});

test("leak check: a private item is held, private rules refuse the whole batch", () => {
  const leaks = (s: string) => s.includes("SECRET");
  const items = [item("design", "a"), { ...item("research", "5"), prompt: "see SECRET path" }, item("code", "c")];
  const r = buildGeminiBatches(items, { kinds: KINDS, leaks });
  assert.deepEqual(r.held, ["research:5"]);
  assert.deepEqual(r.copies.flatMap((c) => c.ids), ["design:a", "code:c"]);
  assert.ok(!r.copies[0]!.text.includes("SECRET"));
  assert.throws(() => buildGeminiBatches([item("design", "a")], { kinds: { ...KINDS, design: { rules: "SECRET rules", ending: designBatchEnding } }, leaks }), /private/);
  assert.deepEqual(buildGeminiBatches([{ ...item("code", "a"), prompt: "SECRET" }], { kinds: KINDS, leaks }), { copies: [], held: ["code:a"] });
});

test("endings: one item is singular; many name each tag; code sends a diff per task", () => {
  assert.match(designBatchEnding([{ id: "a" }]), /Send the design with/);
  assert.match(designBatchEnding([{ id: "a" }, { id: "b" }]), /separate calls per design.*KesherAI#a KesherAI#b/s);
  assert.match(codeBatchEnding([{ id: "a" }, { id: "b" }]), /One call per task/);
});

test("request: kinds, scope, category, keys and limits are checked", () => {
  assert.deepEqual(parseBatchRequest({ scope: "waiting", kinds: ["design", "code", "design"] }), { ok: true, sel: { scope: "waiting", kinds: ["design", "code"] } });
  assert.deepEqual(parseBatchRequest({ scope: "category", category: "0a", maxChars: 12000.7 }), { ok: true, sel: { scope: "category", category: "0a" }, maxChars: 12000 });
  assert.deepEqual(parseBatchRequest({ ids: ["design:a", "design:a", "deep:9"] }), { ok: true, sel: { ids: ["design:a", "deep:9"] } });
  for (const bad of [{ scope: "none" }, { scope: "category" }, { ids: ["a"] }, { ids: ["../x"] }, { ids: "a" }, { kinds: ["video"] }]) assert.equal(parseBatchRequest(bad).ok, false, JSON.stringify(bad));
  assert.deepEqual(parseBatchRequest(null), { ok: true, sel: {} });
});

test("limits: clamped to the range, partial patches keep the rest; slots: items in progress cost none", () => {
  assert.deepEqual(cleanBatchLimits(undefined), { maxInFlight: 10, perCopy: 10 });
  assert.equal(cleanBatchLimits({ perCopy: 99 }).perCopy, 12);
  assert.deepEqual(cleanBatchLimits({ maxInFlight: 500, perCopy: 0 }), { maxInFlight: 100, perCopy: 1 });
  assert.deepEqual(cleanBatchLimits({ maxInFlight: 12.9 }, { maxInFlight: 3, perCopy: 6 }), { maxInFlight: 12, perCopy: 6 });
  assert.deepEqual(cleanBatchLimits({ maxInFlight: "x" }, { maxInFlight: 3, perCopy: 6 }), { maxInFlight: 3, perCopy: 6 });
  const rows = [row("design", "a", { state: "sent" }), row("design", "b"), row("design", "c"), row("code", "d")];
  assert.deepEqual(fitSlots(["design:b", "design:c", "code:d"], rows, 3), { free: 2, fit: ["design:b", "design:c"], over: 1 });
  assert.deepEqual(fitSlots(["design:a", "design:b"], rows, 1), { free: 0, fit: ["design:a"], over: 1 });
});
