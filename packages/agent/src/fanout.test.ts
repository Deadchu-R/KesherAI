import assert from "node:assert/strict";
import { test } from "node:test";
import { fanoutSynthesize, parseSubtasks } from "./fanout.js";
import type { ModelTurn } from "./session.js";

const sig = new AbortController().signal;
/** A model that answers from a function of what it was asked, and counts how many ran at once. */
function model(reply: (system: string, user: string) => string, gate?: { now: number; peak: number }): ModelTurn {
  return async (req) => {
    if (gate) { gate.now++; gate.peak = Math.max(gate.peak, gate.now); await new Promise((r) => setTimeout(r, 5)); gate.now--; }
    const text = reply(String(req.messages[0]!.content), String(req.messages[1]!.content));
    return { text, toolCalls: [] };
  };
}
const report = (f: string) => JSON.stringify({ findings: [f], confidence: 0.9 });

test("parseSubtasks: JSON, numbered lines, duplicates and the cap", () => {
  assert.deepEqual(parseSubtasks('{"subtasks":["a","b","a"]}', 5), ["a", "b"]);
  assert.deepEqual(parseSubtasks("1. one\n2) two\n- three", 2), ["one", "two"]);
  assert.deepEqual(parseSubtasks("just one thing", 3), ["just one thing"]);
  assert.deepEqual(parseSubtasks("", 3), []);
});

test("plan, isolated workers, synthesis; every hop is reported", async () => {
  const seen: string[] = [];
  const hops: string[] = [];
  const r = await fanoutSynthesize("compare X and Y", {
    planner: model(() => '{"subtasks":["what is X","what is Y","which is faster"]}'),
    worker: model((_s, u) => { seen.push(u); return report(`answer to ${/Your question:\n(.*)$/s.exec(u)![1]}`); }),
    synthesizer: model((_s, u) => `FINAL from ${(u.match(/Report \d/g) ?? []).length} reports`),
    onHop: (h) => hops.push(h.role),
  }, sig);
  assert.equal(r.answer, "FINAL from 3 reports");
  assert.equal(r.reports.length, 3);
  assert.deepEqual(hops.filter((h) => h === "worker").length, 3);
  assert.equal(hops[0], "planner");
  assert.equal(hops.at(-1), "synthesizer");
  // Each worker saw the request and only its own question.
  assert.ok(seen.every((u) => u.includes("compare X and Y")));
  assert.ok(seen[0]!.includes("what is X") && !seen[0]!.includes("what is Y"));
});

test("concurrency is capped at 4 and defaults to 1 when no model id says otherwise", async () => {
  const run = async (opts: { concurrency?: number; workerModel?: string } = {}) => {
    const gate = { now: 0, peak: 0 };
    await fanoutSynthesize("q", { planner: model(() => '{"subtasks":["a","b","c","d","e"]}'), worker: model(() => report("f"), gate), synthesizer: model(() => "ok"), workers: 5, ...opts }, sig);
    return gate.peak;
  };
  assert.equal(await run(), 1);
  assert.equal(await run({ concurrency: 9 }), 1); // no model id: counts as local, one worker at a time
  assert.equal(await run({ concurrency: 9, workerModel: "openai/gpt-5" }), 4);
});

test("four delayed workers: a local model answers one at a time, the cloud four at once", async () => {
  const run = async (workerModel: string) => {
    const gate = { now: 0, peak: 0 };
    await fanoutSynthesize("q", { planner: model(() => '{"subtasks":["a","b","c","d"]}'), worker: model(() => report("f"), gate), synthesizer: model(() => "ok"), workers: 4, concurrency: 4, workerModel }, sig);
    return gate.peak;
  };
  assert.equal(await run("ollama/qwen3"), 1);
  assert.equal(await run("openai/gpt-5"), 4);
});

test("a failing worker loses only its hop; no usable report gives an empty answer", async () => {
  let n = 0;
  const flaky: ModelTurn = async () => { if (n++ === 1) throw new Error("boom"); return { text: report("ok"), toolCalls: [] }; };
  const r = await fanoutSynthesize("q", { planner: model(() => '{"subtasks":["a","b","c"]}'), worker: flaky, synthesizer: model(() => "done") }, sig);
  assert.equal(r.reports.length, 2);
  assert.equal(r.hops.filter((h) => h.failed).length, 1);
  assert.equal(r.answer, "done");
  const dead: ModelTurn = async () => { throw new Error("x"); };
  const none = await fanoutSynthesize("q", { planner: dead, worker: dead, synthesizer: model(() => "never") }, sig);
  assert.equal(none.answer, "");
});

test("a failing planner falls back to the whole request as one question", async () => {
  const dead: ModelTurn = async () => { throw new Error("x"); };
  const r = await fanoutSynthesize("the whole thing", { planner: dead, worker: model(() => report("f")), synthesizer: model(() => "a") }, sig);
  assert.equal(r.hops.filter((h) => h.role === "worker").length, 1);
  assert.equal(r.answer, "a");
});

test("an abort stops before the synthesizer", async () => {
  const ac = new AbortController();
  const r = await fanoutSynthesize("q", { planner: model(() => '{"subtasks":["a","b","c"]}'), worker: model(() => { ac.abort(); return report("f"); }), synthesizer: model(() => "never") }, ac.signal);
  assert.equal(r.answer, "");
});
