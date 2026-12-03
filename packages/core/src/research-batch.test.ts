import assert from "node:assert/strict";
import { test } from "node:test";
import { submitEnding } from "./research-deep.js";
import { BATCH_END, batchIds, buildBatchPrompt, chunkLines, splitBatch, splitBatchWithModel, type BatchItem } from "./research-batch.js";
import type { AskJson } from "./tool-router.js";

const ITEMS: BatchItem[] = [
  { id: 3, title: "KesherAI#3 Voice mode", topic: "voice mode like ChatGPT" },
  { id: 5, title: "KesherAI#5 Sync engine", topic: "phone and PC sync" },
  { id: 7, title: "KesherAI#7 סוכן תמונות", topic: "image agent" },
];
const body = (t: string) => `What competitors do for ${t}.\nLanguage and weight: TypeScript in the core.\nS — Build ${t} — How to check it is done: it works.`;

test("research batch: the prompt names every id, asks for exact headings in order, one submit call per section, and the end line", () => {
  const p = buildBatchPrompt(ITEMS, { prefix: "KesherAI research:", context: "KesherAI is an app.", rule: "Answer as a report. Then call kesher_submit_research with the report." });
  assert.equal(p.split("\n")[0], "KesherAI research: batch KesherAI#3 KesherAI#5 KesherAI#7");
  assert.ok(p.indexOf("## KesherAI research: KesherAI#3 Voice mode") < p.indexOf("## KesherAI research: KesherAI#5 Sync engine"));
  assert.match(p, /## KesherAI research: KesherAI#7 סוכן תמונות/);
  assert.match(p, /kesher_submit_research with the report/);
  assert.match(p, /one call per section/);
  assert.match(p, /"Language and weight"/);
  assert.match(p, new RegExp(`After the last section write this line alone: ${BATCH_END}\\n\\nDelivery`));
  assert.ok(p.endsWith(submitEnding([3, 5, 7])));
  assert.deepEqual(batchIds(p), [3, 5, 7]);
  assert.deepEqual(batchIds(`Schedule this task: run it once at 21:00 (Israel time).\n${p}`), [3, 5, 7]);
  assert.equal(batchIds("KesherAI#3 Voice mode\nResearch topic: batch processing"), undefined);
});

test("research batch: split by exact headings (markdown, bold and RTL marks tolerated); the text after the end line is left out", () => {
  const answer = [
    "Here are the three researches.",
    "## KesherAI research: KesherAI#3 Voice mode", body("voice"),
    "\u200f**KesherAI research: KesherAI#5 Sync engine**", body("sync"),
    "### \u202bKesherAI research: KesherAI#7 סוכן תמונות\u202c", body("images"),
    "KesherAI batch end",
    "Anything else I can help with?",
  ].join("\n");
  const s = splitBatch(answer, ITEMS)!;
  assert.deepEqual(s.map((x) => [x.id, x.title]), [[3, "KesherAI#3 Voice mode"], [5, "KesherAI#5 Sync engine"], [7, "KesherAI#7 סוכן תמונות"]]);
  assert.match(s[1]!.text, /^What competitors do for sync\.[\s\S]*S — Build sync/);
  assert.ok(!s[2]!.text.includes("help with"), "nothing after the end line");
  // Sections in another order are matched by their id.
  const swapped = splitBatch(["## KesherAI research: KesherAI#5 Sync engine", body("sync"), "## KesherAI research: KesherAI#3 Voice mode", body("voice"), "## KesherAI research: KesherAI#7 x", body("x")].join("\n"), ITEMS)!;
  assert.deepEqual(swapped.map((x) => x.id), [5, 3, 7]);
  // Missing headings or a count that does not match: no deterministic split.
  assert.equal(splitBatch(`## KesherAI research: KesherAI#3 Voice mode\n${body("voice")}`, ITEMS), undefined);
  assert.equal(splitBatch("Voice\nSync\nImages", ITEMS), undefined);
});

test("research batch: without headings the small model gives start lines (chunked); the text is cut there, never rewritten", async () => {
  const filler = "Background detail line.\n".repeat(1200);
  const answer = ["Voice mode", body("voice"), filler, "Sync engine findings", body("sync"), BATCH_END].join("\n");
  const calls: string[] = [];
  const ask: AskJson = async (_sys, user) => {
    calls.push(user);
    const starts = [];
    if (user.includes("\nVoice mode\n")) starts.push({ id: 3, line: "Voice mode" });
    if (user.includes("Sync engine findings")) starts.push({ id: 5, line: "**Sync engine findings**" });
    starts.push({ id: 99, line: "Not a research" });
    return JSON.stringify({ starts });
  };
  const s = await splitBatchWithModel(ask, answer, ITEMS, new AbortController().signal);
  assert.ok(calls.length >= 2, "a long answer goes in parts");
  assert.ok(calls.every((c) => c.length < 22_000), "each call stays small");
  assert.deepEqual(s.map((x) => x.id), [3, 5], "the missing section (7) has none: it stays sent");
  assert.match(s[0]!.text, /^Voice mode\nWhat competitors do for voice/);
  assert.ok(!s[1]!.text.includes(BATCH_END));
  // A model that fails: no sections.
  assert.deepEqual(await splitBatchWithModel(async () => "not json", answer, ITEMS, new AbortController().signal), []);
});

test("research batch: chunks end at line ends and cover every line", () => {
  const lines = Array.from({ length: 100 }, (_, i) => `line ${i} ${"x".repeat(50)}`);
  const parts = chunkLines(lines, 1000);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((p) => p.text.length <= 1000));
  assert.deepEqual(parts.flatMap((p) => p.text.split("\n")), lines);
});
