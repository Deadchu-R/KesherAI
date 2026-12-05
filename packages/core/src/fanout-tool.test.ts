import test from "node:test";
import assert from "node:assert/strict";
import type { ModelTurn } from "@kesher/agent";
import { fanoutTool, hopLine, hopsSummary } from "./fanout-tool.js";

/** A fake model: the planner gets JSON, workers a report, the synthesizer an answer. */
const fake: ModelTurn = async (req) => {
  const sys = String(req.messages[0]?.content ?? "");
  if (sys.includes("planner")) return { text: '{"subtasks":["a?","b?","c?"]}' } as never;
  if (sys.includes("synthesizer")) return { text: "The final answer." } as never;
  return { text: '{"findings":["f"],"fileRefs":[],"confidence":0.8,"openQuestions":[]}' } as never;
};

const ctx = (lines: string[] = []) => ({ signal: new AbortController().signal, recordChange: () => undefined, progress: (t: string) => void lines.push(t) });

test("fanout tool returns the answer, lists the workers and reports progress", async () => {
  const tool = fanoutTool({ currentModel: () => "m", turnFor: () => fake });
  const lines: string[] = [];
  const out = await tool.run({ question: "why?" }, ctx(lines));
  const text = typeof out === "string" ? out : out.output;
  assert.match(text, /The final answer\./);
  assert.match(text, /3 of 3 workers reported/);
  assert.ok(lines.some((l) => l.startsWith("Planner")));
  assert.equal(lines.filter((l) => l.startsWith("Worker")).length, 3);
});

test("fanout tool refuses an empty question and a missing model", async () => {
  await assert.rejects(fanoutTool({ currentModel: () => "m", turnFor: () => fake }).run({ question: "  " }, ctx()), /Give the question/);
  await assert.rejects(fanoutTool({ currentModel: () => undefined, turnFor: () => fake }).run({ question: "x" }, ctx()), /No model/);
});

test("hop lines and summary mark failed workers", () => {
  assert.match(hopLine({ role: "worker", index: 1, subtask: "q", text: "", failed: true }), /Worker 2: failed/);
  assert.equal(hopsSummary([{ role: "worker", index: 0, subtask: "q", text: "", failed: true }]), "- 1. (failed) q");
});
