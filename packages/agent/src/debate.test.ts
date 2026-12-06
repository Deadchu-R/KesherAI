import assert from "node:assert/strict";
import { test } from "node:test";
import { debateTurn, modelFamily, parseVerdict, pickCriticModel, quoteEvidence, runEvidence, toolOutputSources } from "./debate.js";
import type { ModelTurn } from "./session.js";

/** A scripted model: answers in order and remembers what it was asked. */
function script(replies: string[], tokens = 10) {
  const asked: string[] = [];
  const model: ModelTurn = async (req, _s, onText) => {
    asked.push(req.messages.map((m) => String(m.content)).join("\n"));
    const text = replies.shift() ?? "";
    onText(text);
    return { text, toolCalls: [], usage: { outputTokens: tokens } };
  };
  return { model, asked };
}
const user = { messages: [{ role: "user" as const, content: "write a haiku" }], tools: [] };
const run = (m: ModelTurn) => { const got: string[] = []; return m(user, new AbortController().signal, (d) => got.push(d)).then((r) => ({ r, got })); };

test("parseVerdict: OK accepts, FIX asks, free text counts as fixes, empty accepts", () => {
  assert.equal(parseVerdict("OK").ok, true);
  assert.equal(parseVerdict("ok.").ok, true);
  assert.deepEqual(parseVerdict("FIX: 1. too long"), { ok: false, fixes: "1. too long" });
  assert.equal(parseVerdict("it has a mistake").ok, false);
  assert.equal(parseVerdict("").ok, true);
});

test("off: the worker answers directly and streams", async () => {
  const w = script(["answer"]);
  const { r, got } = await run(debateTurn(w.model, { planner: script([]).model, critic: script([]).model }, () => false));
  assert.equal(r.text, "answer");
  assert.deepEqual(got, ["answer"]);
});

test("plan, answer, critic OK: one answer, held back until checked, plan rides on the user message", async () => {
  const w = script(["haiku"]);
  const { r, got } = await run(debateTurn(w.model, { planner: script(["1. count syllables"]).model, critic: script(["OK"]).model }, () => true));
  assert.equal(r.text, "haiku");
  assert.deepEqual(got, ["haiku"]);
  assert.match(w.asked[0]!, /count syllables/);
});

test("critic FIX: the worker revises once and the revision is the answer", async () => {
  const w = script(["draft", "better"]);
  const { r } = await run(debateTurn(w.model, { planner: script(["plan"]).model, critic: script(["FIX: too plain"]).model }, () => true));
  assert.equal(r.text, "better");
  assert.match(w.asked[1]!, /too plain/);
});

test("maxRevisions 0 and an exhausted budget both stop at the first answer", async () => {
  const w0 = script(["draft"]);
  assert.equal((await run(debateTurn(w0.model, { planner: script(["p"]).model, critic: script(["FIX: x"]).model, maxRevisions: 0 }, () => true))).r.text, "draft");
  const w1 = script(["draft"]);
  const critic = script(["FIX: x"]);
  const r = (await run(debateTurn(w1.model, { planner: script(["p"], 500).model, critic: critic.model, tokenBudget: 300 }, () => true))).r;
  assert.equal(r.text, "draft");
  assert.equal(critic.asked.length, 0);
});

test("a turn that calls tools is not criticised, and a tool-result turn passes through", async () => {
  const toolModel: ModelTurn = async () => ({ text: "x", toolCalls: [{ id: "1", name: "t", arguments: {} }] });
  const critic = script(["FIX: no"]);
  const { r } = await run(debateTurn(toolModel, { planner: script(["p"]).model, critic: critic.model }, () => true));
  assert.equal(r.toolCalls.length, 1);
  assert.equal(critic.asked.length, 0);
  const seen: string[] = [];
  const m: ModelTurn = async (req) => { seen.push(req.messages.at(-1)!.role); return { text: "ok", toolCalls: [] }; };
  await debateTurn(m, { planner: script([]).model, critic: script([]).model }, () => true)({ messages: [{ role: "tool", toolCallId: "1", toolName: "t", content: "r" }], tools: [] }, new AbortController().signal, () => undefined);
  assert.deepEqual(seen, ["tool"]);
});

test("modelFamily reads the family from ids and file names", () => {
  assert.equal(modelFamily("llamacpp/Qwen3.6-27B-Q4_K_M.gguf"), "qwen");
  assert.equal(modelFamily("C:\\models\\gemma-3-12b.gguf"), "gemma");
  assert.equal(modelFamily("acme-7b"), "acme");
  assert.equal(modelFamily(""), "");
});

test("pickCriticModel takes the first ready model of another family, never the worker's own", () => {
  assert.equal(pickCriticModel("x/qwen3-27b", ["x/qwen3-27b", "x/qwen3-4b", "x/gemma-3-12b", "x/llama-3"]), "x/gemma-3-12b");
  assert.equal(pickCriticModel("x/qwen3-27b", ["x/qwen3-4b"]), undefined);
  assert.equal(pickCriticModel("x/qwen3-27b", []), undefined);
});

test("quoteEvidence lists quotes missing from the sources and ignores short ones", () => {
  const src = ["The   budget was approved on Tuesday by the board."];
  assert.equal(quoteEvidence('He said "the budget was approved on tuesday" and "ok".', src), "");
  assert.match(quoteEvidence('He said "the budget was rejected on Tuesday by all".', src), /Quote not found in the sources: "the budget was rejected/);
  assert.equal(quoteEvidence('"a long invented quotation here"', []), "");
});

test("the critic gets the evidence and a failing evidence hook is ignored", async () => {
  const c = script(["OK"]);
  await run(debateTurn(script(["haiku"]).model, { planner: script([""]).model, critic: c.model, evidence: () => "Quote not found: x" }, () => true));
  assert.match(c.asked[0]!, /Evidence found without a model[\s\S]*Quote not found: x/);
  const c2 = script(["OK"]);
  await run(debateTurn(script(["haiku"]).model, { planner: script([""]).model, critic: c2.model, evidence: () => { throw new Error("no"); } }, () => true));
  assert.doesNotMatch(c2.asked[0]!, /Evidence/);
});

test("onChecked: tells once the critic really checked, and whether it changed the answer", async () => {
  const seen: Array<{ revised: boolean }> = [];
  const ok = script(["draft"]);
  await run(debateTurn(ok.model, { planner: script(["plan"]).model, critic: script(["OK"]).model, onChecked: (i) => seen.push(i) }, () => true));
  assert.deepEqual(seen, [{ revised: false }]);
  const fix = script(["draft", "better"]);
  await run(debateTurn(fix.model, { planner: script(["plan"]).model, critic: script(["FIX: 1. wrong"]).model, onChecked: (i) => seen.push(i) }, () => true));
  assert.deepEqual(seen[1], { revised: true });
  // Off: nothing was checked, nothing is reported.
  await run(debateTurn(script(["x"]).model, { planner: script([]).model, critic: script([]).model, onChecked: (i) => seen.push(i) }, () => false));
  assert.equal(seen.length, 2);
});

test("runEvidence: a pass claim against a failed run is reported, other cases stay silent", () => {
  const failed = "# tests 12\n# pass 10\n# fail 2\n";
  assert.match(runEvidence("All the tests pass now.", ["unrelated", failed]), /latest test\/lint run in this chat failed: # fail 2/);
  assert.match(runEvidence("הבדיקות עברו", ["src/a.ts(3,1): error TS2304: x"]), /error TS2304/);
  assert.equal(runEvidence("I changed the file.", [failed]), "");
  assert.equal(runEvidence("All tests pass.", ["# tests 3\n# pass 3\n# fail 0\n", failed]), "");
  assert.equal(runEvidence("All tests pass.", ["just a file"]), "");
});

test("toolOutputSources: tool results newest first, the full output of a shortened one, capped", () => {
  const msgs = [
    { role: "user" as const, content: "q" },
    { role: "tool" as const, content: "short a", original: "the full text of a" },
    { role: "assistant" as const, content: "ignored" },
    { role: "tool" as const, content: "b result" },
  ];
  assert.deepEqual(toolOutputSources(msgs), ["b result", "the full text of a"]);
  assert.deepEqual(toolOutputSources(msgs, 10), ["b result", "th"]);
});

test("evidence gets the conversation, so a quote no tool returned reaches the critic", async () => {
  const seen: string[] = [];
  const critic = script(["OK"]);
  const req = { messages: [{ role: "tool" as const, content: "The release notes say the cache is cleared nightly." }, { role: "user" as const, content: "what do the notes say?" }], tools: [] };
  const t = debateTurn(script(['It says "the cache is cleared nightly" and "all drives are encrypted by default".']).model, { planner: script(["plan"]).model, critic: critic.model, evidence: (a, m) => { const e = quoteEvidence(a, toolOutputSources(m)); seen.push(e); return e; } }, () => true);
  await t(req, new AbortController().signal, () => undefined);
  assert.match(seen[0]!, /all drives are encrypted by default/);
  assert.doesNotMatch(seen[0]!, /cache is cleared/);
  assert.match(critic.asked[0]!, /Quote not found in the sources/);
});
