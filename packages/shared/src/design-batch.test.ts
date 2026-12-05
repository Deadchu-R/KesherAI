import assert from "node:assert/strict";
import { test } from "node:test";
import { buildDesignBatches, designBatchEnding, designBatchHeading, DESIGN_BATCH, parseDesignBatchRequest, selectDesignRows, type DesignBatchRow } from "./design-batch.js";

const item = (id: string, size = 200) => ({ id, title: `KesherAI-D#${id} מסך ${id}`, prompt: `Design task ${id}: ${"x".repeat(size)}` });
const row = (id: string, over: Partial<DesignBatchRow> = {}): DesignBatchRow => ({ id, screen: `S${id}`, category: "3", state: "waiting", chars: 100, ...over });
const RULES = "RULES-ONCE";

test("select: ids win and keep list order; waiting, category, all; held never", () => {
  const rows = [row("a"), row("b", { state: "asked" }), row("c", { category: "0a" }), row("d", { held: true })];
  assert.deepEqual(selectDesignRows(rows, { scope: "all" }).map((r) => r.id), ["a", "b", "c"]);
  assert.deepEqual(selectDesignRows(rows, { scope: "waiting" }).map((r) => r.id), ["a", "c"]);
  assert.deepEqual(selectDesignRows(rows, { scope: "category", category: "0a" }).map((r) => r.id), ["c"]);
  assert.deepEqual(selectDesignRows(rows, { ids: ["c", "a", "d"], scope: "waiting" }).map((r) => r.id), ["a", "c"]);
  assert.deepEqual(selectDesignRows(rows, {}).map((r) => r.id), ["a", "b", "c"]);
});

test("one copy: rules once, each design as KesherAI#<id> design: <screen> with its title and task_id, the ending", () => {
  const r = buildDesignBatches([item("t1"), item("t2")], { rules: RULES });
  assert.equal(r.copies.length, 1);
  const t = r.copies[0]!.text;
  assert.match(t.split("\n")[0]!, /^KesherAI design batch KesherAI#t1 KesherAI#t2$/);
  assert.equal(t.split(RULES).length - 1, 1);
  assert.match(t, /1\. ## KesherAI#t1 design: מסך t1\nTitle: KesherAI-D#t1 מסך t1\ntask_id: t1/);
  assert.match(t, /2\. ## KesherAI#t2 design: מסך t2/);
  assert.match(t, /kesher_submit_design/);
  assert.match(t, /KESHER-DESIGN-ID: <task_id>/);
  assert.ok(t.trimEnd().endsWith("Not sent: <the tags that did not, or none>.\""), "ends with the closing line");
  assert.deepEqual(r.copies[0]!.ids, ["t1", "t2"]);
});

test("split by count: copy k of n, each with the rules and its own ids; the order is kept", () => {
  const items = Array.from({ length: 9 }, (_, i) => item(`t${i + 1}`));
  const r = buildDesignBatches(items, { rules: RULES });
  assert.deepEqual(r.copies.map((c) => c.ids.length), [4, 4, 1]);
  assert.deepEqual(r.copies.flatMap((c) => c.ids), items.map((i) => i.id));
  r.copies.forEach((c, n) => {
    assert.equal(c.index, n + 1);
    assert.equal(c.total, 3);
    assert.match(c.text.split("\n")[0]!, new RegExp(`\\(copy ${n + 1} of 3\\)$`));
    assert.equal(c.text.split(RULES).length - 1, 1);
  });
});

test("split by size: a copy stays within the limit; a design bigger than a copy goes alone", () => {
  const items = [item("a", 4000), item("b", 4000), item("c", 4000), item("big", 20_000), item("d", 100)];
  const r = buildDesignBatches(items, { rules: RULES, maxChars: DESIGN_BATCH.minChars });
  for (const c of r.copies) assert.ok(c.ids.length === 1 || c.chars <= DESIGN_BATCH.minChars, `${c.ids} fits`);
  assert.deepEqual(r.copies.flatMap((c) => c.ids), ["a", "b", "c", "big", "d"]);
  assert.deepEqual(r.copies.find((c) => c.ids.includes("big"))!.ids, ["big"]);
});

test("ids: bad or repeated ids are dropped; the heading is one line", () => {
  const r = buildDesignBatches([item("ok"), { id: "bad id\n", title: "x", prompt: "p" }, item("ok")], { rules: RULES });
  assert.deepEqual(r.copies[0]!.ids, ["ok"]);
  assert.equal(designBatchHeading("t1", "a\n‏b   c"), "KesherAI#t1 design: a b c");
});

test("leak check: a private design is held, private rules refuse the whole batch", () => {
  const leaks = (s: string) => s.includes("SECRET");
  const items = [item("a"), { ...item("b"), prompt: "see SECRET path" }, item("c")];
  const r = buildDesignBatches(items, { rules: RULES, leaks });
  assert.deepEqual(r.held, ["b"]);
  assert.deepEqual(r.copies.flatMap((c) => c.ids), ["a", "c"]);
  assert.ok(!r.copies[0]!.text.includes("SECRET"));
  assert.throws(() => buildDesignBatches([item("a")], { rules: "SECRET rules", leaks }), /private/);
  assert.deepEqual(buildDesignBatches([{ ...item("a"), prompt: "SECRET" }], { rules: RULES, leaks }), { copies: [], held: ["a"] });
});

test("ending: one design is singular; many name each tag", () => {
  assert.match(designBatchEnding([item("a")]), /Send the design with/);
  assert.match(designBatchEnding([item("a"), item("b")]), /separate calls per design.*KesherAI#a KesherAI#b/s);
});

test("request: scope, category, ids and limits are checked", () => {
  assert.deepEqual(parseDesignBatchRequest({ scope: "waiting" }), { ok: true, sel: { scope: "waiting" } });
  assert.deepEqual(parseDesignBatchRequest({ scope: "category", category: "0a", maxChars: 12000.7 }), { ok: true, sel: { scope: "category", category: "0a" }, maxChars: 12000 });
  assert.deepEqual(parseDesignBatchRequest({ ids: ["a", "a", "b"] }), { ok: true, sel: { ids: ["a", "b"] } });
  assert.equal(parseDesignBatchRequest({ scope: "none" }).ok, false);
  assert.equal(parseDesignBatchRequest({ scope: "category" }).ok, false);
  assert.equal(parseDesignBatchRequest({ ids: ["../x"] }).ok, false);
  assert.equal(parseDesignBatchRequest({ ids: "a" }).ok, false);
  assert.deepEqual(parseDesignBatchRequest(null), { ok: true, sel: {} });
});
