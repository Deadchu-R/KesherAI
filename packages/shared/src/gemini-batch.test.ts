import assert from "node:assert/strict";
import { test } from "node:test";
import { buildGeminiBatches, cleanBatchLimits, GEM_POINTER, geminiGemInstructions, textFingerprint, fitSlots, codeBatchEnding, designBatchEnding, GEMINI_BATCH, batchHeading, parseBatchRequest, selectBatchRows, shortDesignBrief, SHORTENED_MARK, type GeminiBatchItem, type GeminiBatchKindText, type GeminiBatchRow } from "./gemini-batch.js";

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

test("ten long design briefs (6.12 bug: only 3 landed in the copy): one copy holds all ten, each shortened to its essentials", () => {
  // As designTaskPrompt builds them: the screen, what to change, a long why, then the board pictures block.
  const brief = (i: number) => [`Design task KesherAI-D#d${i}: a new look for an existing KesherAI screen: "מסך ${i}".`, `What to change:\n${"שינוי ארוך ".repeat(250)}`, `Why (the goal or the research finding behind it):\n${"research finding ".repeat(400)}`, `The current board (a picture; open it to see the screen as it is now): https://example.test/b${i}.png\nAll boards: https://example.test/`].join("\n\n");
  const items = Array.from({ length: 10 }, (_, i): GeminiBatchItem => ({ kind: "design", id: `d${i}`, title: `KesherAI-D#d${i} מסך ${i}`, prompt: brief(i) }));
  assert.ok(items.every((i) => i.prompt.length > 9_000), "each full brief is long");
  const r = buildGeminiBatches(items, { kinds: { ...KINDS, design: { rules: "R".repeat(6_500), ending: designBatchEnding } }, maxChars: GEMINI_BATCH.maxChars });
  assert.equal(r.copies.length, 1, "one copy");
  assert.deepEqual(r.copies[0]!.ids, items.map((i) => `design:${i.id}`), "all ten, in order");
  assert.ok(r.copies[0]!.chars <= GEMINI_BATCH.maxChars);
  for (let i = 0; i < 10; i++) assert.match(r.copies[0]!.text, new RegExp(`https://example\\.test/b${i}\\.png`), "the board pictures are kept");
  assert.equal(count(r.copies[0]!.text, SHORTENED_MARK.trim()), 10, "each says it was shortened");
  assert.equal(count(r.copies[0]!.text, "R".repeat(6_500)), 1, "the rules once");
});

test("shortDesignBrief: unchanged when it fits; cut in the head, the board block kept whole, within the size", () => {
  assert.equal(shortDesignBrief("short brief"), "short brief");
  const p = `Head line.\n\nWhat to change:\n${"x".repeat(5000)}\n\nNo board exists for this screen yet. All boards: https://example.test/`;
  const s = shortDesignBrief(p, 1000);
  assert.ok(s.length <= 1000, `${s.length}`);
  assert.ok(s.startsWith("Head line.") && s.endsWith("No board exists for this screen yet. All boards: https://example.test/"));
  assert.ok(!/[\ud800-\udbff]$/.test(shortDesignBrief(`${"a".repeat(10)}${"😀".repeat(2000)}`, 300).split(SHORTENED_MARK)[0]!), "no half emoji");
});

test("split by size: within the limit; an item bigger than a copy goes alone", () => {
  const items = [item("design", "a", 4000), item("code", "b", 4000), item("research", "c", 4000), item("code", "big", 20_000), item("code", "d", 100)];
  const r = buildGeminiBatches(items, { kinds: KINDS, maxChars: GEMINI_BATCH.minChars });
  for (const c of r.copies) assert.ok(c.ids.length === 1 || c.chars <= GEMINI_BATCH.minChars, `${c.ids} fits`);
  assert.deepEqual(r.copies.flatMap((c) => c.ids), ["design:a", "code:b", "research:c", "code:big", "code:d"]);
  assert.deepEqual(r.copies.find((c) => c.ids.includes("code:big"))!.ids, ["code:big"]);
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
  assert.deepEqual(cleanBatchLimits(undefined), { maxInFlight: 10, perCopy: 10, copyChars: 7_000 });
  assert.equal(cleanBatchLimits({ perCopy: 99 }).perCopy, 12);
  assert.deepEqual(cleanBatchLimits({ maxInFlight: 500, perCopy: 0, copyChars: 1e9 }), { maxInFlight: 100, perCopy: 1, copyChars: 60_000 });
  assert.deepEqual(cleanBatchLimits({ maxInFlight: 12.9 }, { maxInFlight: 3, perCopy: 6, copyChars: 9_000 }), { maxInFlight: 12, perCopy: 6, copyChars: 9_000 });
  assert.deepEqual(cleanBatchLimits({ maxInFlight: "x", copyChars: 10 }, { maxInFlight: 3, perCopy: 6, copyChars: 9_000 }), { maxInFlight: 3, perCopy: 6, copyChars: 2_000 });
  // A base saved before 7.12 (no budget) gets the default.
  assert.equal(cleanBatchLimits({}, { maxInFlight: 3, perCopy: 6 } as never).copyChars, 7_000);
  const rows = [row("design", "a", { state: "sent" }), row("design", "b"), row("design", "c"), row("code", "d")];
  assert.deepEqual(fitSlots(["design:b", "design:c", "code:d"], rows, 3), { free: 2, fit: ["design:b", "design:c"], over: 1 });
  assert.deepEqual(fitSlots(["design:a", "design:b"], rows, 1), { free: 0, fit: ["design:a"], over: 1 });
});

test("size budget (7.12): by default a copy stays within 7,000 characters; a task bigger than it goes alone, whole, marked over", () => {
  const items = [item("code", "a", 2500), item("code", "b", 2500), item("code", "c", 2500), item("code", "big", 9000), item("code", "d", 100)];
  const r = buildGeminiBatches(items, { kinds: KINDS, maxItems: 12, stamp: "s1" });
  for (const c of r.copies) assert.ok(c.ids.length === 1 || c.chars <= GEMINI_BATCH.copyChars, `${c.ids} ${c.chars}`);
  assert.deepEqual(r.copies.flatMap((c) => c.ids), ["code:a", "code:b", "code:c", "code:big", "code:d"], "every item once, in order");
  const big = r.copies.find((c) => c.ids.includes("code:big"))!;
  assert.deepEqual([big.ids, big.over], [["code:big"], true]);
  assert.ok(big.text.includes("x".repeat(9000)), "never cut to fit");
  assert.ok(r.copies.filter((c) => c !== big).every((c) => !c.over));
  assert.ok(r.copies.length >= 3);
});

test("Gem mode: one pointer line instead of the rules; no kind with rules: no pointer; the Gem text holds every kind's rules", () => {
  const items = [item("design", "a"), item("code", "b")];
  const withRules = buildGeminiBatches(items, { kinds: KINDS }).copies[0]!.text;
  const gem = buildGeminiBatches(items, { kinds: KINDS, gem: true }).copies[0]!.text;
  assert.match(withRules, /DESIGN-RULES/);
  assert.doesNotMatch(gem, /DESIGN-RULES|CODE-RULES/);
  assert.equal(count(gem, GEM_POINTER), 1);
  assert.match(gem, /kesher_submit_design/, "the delivery steps stay");
  assert.doesNotMatch(buildGeminiBatches([item("deep", "7")], { kinds: KINDS, gem: true }).copies[0]!.text, new RegExp(GEM_POINTER.slice(0, 20)));
  const g = geminiGemInstructions(KINDS);
  for (const k of ["DESIGN-RULES", "CODE-RULES", "RESEARCH-RULES"]) assert.equal(count(g, k), 1, k);
  assert.match(g, /## Rules for the KesherAI design tasks/);
  assert.equal(geminiGemInstructions({ deep: { rules: "" } }), "");
});

test("textFingerprint: same text same print, any change a new one", () => {
  assert.equal(textFingerprint("abc"), textFingerprint("abc"));
  assert.notEqual(textFingerprint("abc"), textFingerprint("abd"));
  assert.match(textFingerprint("שלום"), /^[a-z0-9]+-[a-z0-9]+$/);
});
