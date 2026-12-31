/**
 * Identity test for the Rust port (apps/kesherd/crates/kesher-core/src/research_adopt.rs): the cases are built by calling
 * the TypeScript; with `KESHER_GOLDEN_WRITE=1` they are first written to the fixture, and always they are compared with it.
 * Made-up data only.
 */
import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error: a plain .mjs helper without types.
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { ADOPT_LIMIT, inboxIdOf, inboxRef, needingPrompt, type AdoptTask } from "./research-adopt.js";
import { BATCH_END, CHUNK_CHARS, MAX_BATCH, SECTION_HEAD, batchIds, buildBatchPrompt, chunkLines, splitBatch, splitBatchWithModel, type BatchItem } from "./research-batch.js";
import { DEEP_BACKFILL_IDS, SUBMIT_TOOL, buildDeepPrompt, buildDeepSubmitPrompt, isDeepTopic, submitEnding, topicPart } from "./research-deep.js";

interface Case { fn: string; in: unknown[]; out: unknown }

const task = (id: string, o: Partial<AdoptTask> = {}): AdoptTask => ({ id, title: `Topic ${id}`, kind: "research", executor: "gemini", status: "waiting", ...o });
const items = (...ids: number[]): BatchItem[] => ids.map((id) => ({ id, title: `KesherAI#${id} topic ${id}`, topic: `topic ${id}` }));
const wording = { prefix: "KesherAI research:", context: "KesherAI is a local assistant.", rule: "  Write the report.  " };

export async function build(): Promise<Case[]> {
  const cases: Case[] = [];
  const add = (fn: string, args: unknown[], out: unknown) => cases.push({ fn, in: args, out: out === undefined ? null : out });

  add("consts", [], { ADOPT_LIMIT, BATCH_END, SECTION_HEAD, MAX_BATCH, CHUNK_CHARS, SUBMIT_TOOL, DEEP_BACKFILL_IDS });

  for (const id of ["7", "", "a:b", "שלום"]) add("inboxRef", [id], inboxRef(id));
  for (const ref of ["inbox:7", "inbox:", "inbox", "xinbox:7", "", "Inbox:7"]) add("inboxIdOf", [ref], inboxIdOf(ref));
  add("inboxIdOf", [null], inboxIdOf(undefined));

  const mixed: AdoptTask[] = [
    task("1"), task("2", { status: "running" }), task("3", { kind: "code" }), task("4", { executor: "claude" }), task("5", { status: "queued" }),
    task("6", { title: "   " }), task("7", { status: "deferred-quota" }), task("8", { title: "מחקר בעברית" }), { id: "9", title: "no kind", status: "waiting" },
  ];
  add("needingPrompt", [mixed, []], needingPrompt(mixed, new Set()).map((t) => t.id));
  add("needingPrompt", [mixed, ["1", "5"]], needingPrompt(mixed, new Set(["1", "5"])).map((t) => t.id));
  const many = Array.from({ length: 40 }, (_, i) => task(String(i)));
  add("needingPrompt", [many, ["0"]], needingPrompt(many, new Set(["0"])).map((t) => t.id));
  add("needingPrompt", [[], []], []);

  // research-deep
  for (const ids of [[3], [3, 5], [], [12, 13, 14]]) add("submitEnding", [ids], submitEnding(ids));
  for (const [t, e] of [["Deep dive", undefined], ["a deeper look", undefined], ["מחקר מעמיק", undefined], ["plain", true], ["a deep topic", false], ["L: deep (done when: x)", undefined], ["L: plain (done when: a deep result)", undefined], ["plain", "yes"], ["DEEP", null], ["", undefined], ["אבגמעמיקדה", undefined]] as Array<[string, unknown]>) {
    add("isDeepTopic", [t, e ?? null], isDeepTopic(t, e));
  }
  for (const t of ["L: Big topic (done when: it works)", "  m : lower done when: x\nmore", "S:topic", "Sx: topic", "no prefix done when: tail", "topic (  Done When  : a\nb)", "", "   ", "מחקר (done when: סיום)", "XL: x"]) add("topicPart", [t], topicPart(t));
  const dp = { id: 5, title: "KesherAI#5 topic", topic: "topic five", context: "ctx", rule: "rule" };
  add("buildDeepPrompt", [dp], buildDeepPrompt(dp));
  for (const id of [1, 42]) add("buildDeepSubmitPrompt", [id], buildDeepSubmitPrompt(id));

  // research-batch
  const two = items(3, 5);
  add("buildBatchPrompt", [two, wording], buildBatchPrompt(two, wording));
  const odd = [{ id: 8, title: "KesherAI#8 ‏מחקר   עברית‏", topic: " נושא\nשורה " }];
  add("buildBatchPrompt", [odd, { prefix: "  ​ ", context: "c", rule: "r" }], buildBatchPrompt(odd, { prefix: "  ​ ", context: "c", rule: "r" }));
  const eight = items(1, 2, 3, 4, 5, 6, 7, 8);
  add("buildBatchPrompt", [eight, wording], buildBatchPrompt(eight, wording));
  add("buildBatchPrompt", [[], wording], buildBatchPrompt([], wording));

  for (const p of ["KesherAI research: batch KesherAI#3 KesherAI#5", "x\nKesherAI research: batch KesherAI#3\nKesherAI#4", "hello", "", "batch only", "a\n\n\nb\nKesherAI research: batch KesherAI#9", "kesherai‏ BATCH KESHERAI#12  kesherai#1234567", "KesherAI#3 batch", "this is a batches kesherai#4", "שלום KesherAI batch KesherAI#2"]) add("batchIds", [p], batchIds(p));

  const good = ["intro", "## KesherAI research: KesherAI#3 topic 3", "text 3a", "text 3b", "", "## KesherAI research: KesherAI#5 topic 5", "text 5", BATCH_END, "after the end"].join("\n");
  add("splitBatch", [good, two], splitBatch(good, two));
  const marks = ["‏**KesherAI research: KesherAI#5 topic 5**", "five", "1. ### kesherai research: KesherAI#3 topic 3 **", "three", "**KesherAI batch end**"].join("\n");
  add("splitBatch", [marks, two], splitBatch(marks, two));
  const byPlace = ["## KesherAI research: first", "a", "## KesherAI research: second", "b"].join("\n");
  add("splitBatch", [byPlace, two], splitBatch(byPlace, two));
  const dupe = ["## KesherAI research: KesherAI#3 x", "a", "## KesherAI research: KesherAI#3 y", "b"].join("\n");
  add("splitBatch", [dupe, two], splitBatch(dupe, two));
  add("splitBatch", ["no headings at all", two], splitBatch("no headings at all", two));
  add("splitBatch", [good, items(3)], splitBatch(good, items(3)));
  add("splitBatch", ["", two], splitBatch("", two));
  const endFirst = [BATCH_END, "## KesherAI research: KesherAI#3 a"].join("\n");
  add("splitBatch", [endFirst, items(3)], splitBatch(endFirst, items(3)));
  const hebrew = ["## KesherAI research: KesherAI#3 מחקר ראשון", "תוכן א", "## KesherAI research: KesherAI#5 מחקר שני", "תוכן ב"].join("\n");
  add("splitBatch", [hebrew, two], splitBatch(hebrew, two));

  const lines = ["aaaa", "bbbb", "cccc", "dddd", "eeee"];
  for (const max of [4, 5, 9, 10, 14, 100]) add("chunkLines", [lines, max], chunkLines(lines, max));
  add("chunkLines", [[], 10], chunkLines([], 10));
  add("chunkLines", [["a very long single line of text", "x"], 5], chunkLines(["a very long single line of text", "x"], 5));
  add("chunkLines", [["שלום עולם", "ב"], 6], chunkLines(["שלום עולם", "ב"], 6));

  // splitBatchWithModel with a fake model: scripted replies in order (a "!" reply throws); the calls are recorded.
  const withModel = async (answer: string, its: BatchItem[], replies: string[], aborted = false): Promise<void> => {
    const calls: Array<{ system: string; user: string; strict: boolean }> = [];
    let n = 0;
    const ask = async (system: string, user: string, _schema: unknown, _signal: AbortSignal, o?: { strict?: boolean }): Promise<string> => {
      calls.push({ system, user, strict: o?.strict === true });
      const r = replies[n++] ?? "";
      if (r === "!") throw new Error("down");
      return r;
    };
    const ctl = new AbortController();
    if (aborted) ctl.abort();
    const sections = await splitBatchWithModel(ask, answer, its, ctl.signal);
    add("splitBatchWithModel", [answer, its, replies, aborted], { sections, calls });
  };
  const plain = ["Intro line here", "First research starts", "body one", "Second research starts", "body two", BATCH_END, "tail"].join("\n");
  const starts = JSON.stringify({ starts: [{ id: 3, line: "First research starts" }, { id: 5, line: "**second research starts**" }] });
  await withModel(plain, two, [starts]);
  await withModel(plain, two, ["not json", starts]);
  await withModel(plain, two, ["```json\n" + starts + "\n```"]);
  await withModel(plain, two, ["Here: " + starts + " done"]);
  await withModel(plain, two, ["!"]);
  await withModel(plain, two, ["{\"starts\": 5}", "{\"starts\":[]}"]);
  await withModel(plain, two, [JSON.stringify({ starts: [{ id: "5", line: "Second research starts" }, { id: 3, line: "abc" }, { id: 9, line: "Intro line here" }, { id: 3, line: null }] })]);
  await withModel(plain, two, [starts], true);
  await withModel(plain, items(3), [JSON.stringify({ starts: [{ id: 3, line: "Intro line here" }, { id: 3, line: "First research starts" }] })]);
  const long = Array.from({ length: 12 }, (_, i) => `line ${i} ${"x".repeat(3000)}`).concat(["Late research starts", "late body"]).join("\n");
  await withModel(long, items(3, 5), [JSON.stringify({ starts: [{ id: 3, line: "line 1 " + "x".repeat(3000) }] }), JSON.stringify({ starts: [{ id: 5, line: "Late research starts" }] })]);
  await withModel("", [], []);
  return cases;
}

test("research_adopt: the golden cases match the TypeScript (the Rust port reads the same file)", async () => {
  const cases = await build();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("research_adopt", cases);
  const golden = readGolden("research_adopt") as unknown[];
  assert.equal(golden.length, cases.length);
  cases.forEach((c, i) => assert.equal(JSON.stringify(golden[i]), JSON.stringify(c), `case ${i} (${c.fn})`));
});
