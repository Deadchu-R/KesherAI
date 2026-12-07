import assert from "node:assert/strict";
import { test } from "node:test";
import { findSavings, isBigModel } from "./savings.js";
import type { UsageEntry } from "./usage-log.js";

test("big models are told from small tiers", () => {
  for (const m of ["anthropic/claude-opus-4", "google/gemini-2.5-pro", "openai/gpt-5", "qwen3.6-27b-q4_k_m", "llama-3.3-70b"]) assert.equal(isBigModel(m), true, m);
  for (const m of ["google/gemini-2.5-flash", "openai/gpt-5-mini", "claude-haiku", "qwen3-4b", "gemma-3-12b", "glm-4.7-flash", "", undefined]) assert.equal(isBigModel(m), false, String(m));
});

const end = (model: string, requests: number, extra: Partial<UsageEntry> = {}): UsageEntry => ({ at: 1, level: "info", executor: "opencode", model, size: "S", event: "run-end", numbers: { requests, ok: 1 }, ...extra });

test("a big model on tiny steps three times gives one suggestion per model", () => {
  const list = [end("google/gemini-2.5-pro", 2), end("google/gemini-2.5-pro", 4), end("google/gemini-2.5-pro", 5)];
  const s = findSavings(list).filter((x) => x.model === "google/gemini-2.5-pro");
  assert.equal(s.length, 1);
  assert.equal(s[0]!.numbers?.saved, 11);
  assert.match(s[0]!.why!, /finished 3 small tasks/);
});

test("no suggestion for a small model, bigger steps, failed runs, other sizes or only two runs", () => {
  const list = [
    end("google/gemini-2.5-flash", 1), end("google/gemini-2.5-flash", 1), end("google/gemini-2.5-flash", 1),
    end("openai/gpt-5", 1), end("openai/gpt-5", 9), end("openai/gpt-5", 2, { numbers: { requests: 2, ok: 0 } }), end("openai/gpt-5", 1, { size: "M" }),
    end("claude-opus", 1), end("claude-opus", 1),
  ];
  assert.deepEqual(findSavings(list).filter((x) => x.model), []);
});

test("the same research asked twice in the week gives one suggestion on the later ask", () => {
  const research = [
    { id: "r-2", title: "M: KesherAI#16 Repo map with Tree-sitter (done when: a report)", kind: "research", addedAt: 20 },
    { id: "r-1", title: "Repo Map with Tree-sitter.", kind: "research", addedAt: 10 },
    { id: "r-3", title: "Voice cloning on CPU", kind: "research", addedAt: 30 },
    { id: "c-1", title: "Voice cloning on CPU", kind: "code", addedAt: 40 },
  ];
  const s = findSavings([{ at: 1, level: "info", executor: "gemini", task: "r-2", event: "run-end", numbers: { requests: 6, ok: 1 } }], research);
  assert.equal(s.length, 1);
  assert.equal(s[0]!.task, "r-2");
  assert.equal(s[0]!.executor, "gemini");
  assert.equal(s[0]!.numbers?.saved, 6);
  assert.equal(s[0]!.numbers?.asks, 2);
  assert.match(s[0]!.why!, /asked 2 times this week \(r-1, r-2\)/);
});

test("different or too short research topics are not called repeats", () => {
  const research = [
    { id: "a", title: "Repo map", kind: "research" },
    { id: "b", title: "Repo map", kind: "research" },
    { id: "c", title: "Godot capture without an editor", kind: "research" },
  ];
  assert.deepEqual(findSavings([], research), []);
});
