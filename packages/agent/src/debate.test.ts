import assert from "node:assert/strict";
import { test } from "node:test";
import { debateTurn, parseVerdict } from "./debate.js";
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
