import { test } from "node:test";
import assert from "node:assert/strict";
import { numberedTitle, promptOnlyRows, researchNumbers, type PromptInfo } from "./research-prompt-rows.js";

const p = (id: number, status: PromptInfo["status"], more: Partial<PromptInfo> = {}): PromptInfo => ({ id, title: `KesherAI#${id} topic`, at: id, status, ...more });

test("each prompt is listed once, with its number and state", () => {
  const prompts = [p(1, "not-sent"), p(2, "scheduled"), p(3, "done", { deep: true }), p(4, "sent", { ref: "inbox:r-1" }), p(5, "not-sent", { cancelled: true }), p(6, "sent", { ref: "inbox:gone" })];
  const rows = promptOnlyRows(prompts, new Set(["r-1"]));
  assert.deepEqual(rows.map((r) => [r.id, r.title, r.state]), [["research-1", "#1 topic", "waiting"], ["research-2", "#2 topic", "running"], ["research-3", "#3 topic", "done"], ["research-6", "#6 topic", "running"]]);
  assert.equal(researchNumbers(prompts).get("r-1"), 4);
});

test("a task title gets the number once", () => {
  assert.equal(numberedTitle("watch", 12), "#12 watch");
  assert.equal(numberedTitle("#12 watch", 12), "#12 watch");
  assert.equal(numberedTitle("#120 watch", 12), "#12 #120 watch");
  assert.equal(numberedTitle("watch", undefined), "watch");
});

test("a row says which chat it ran in and names its report", () => {
  const [row] = promptOnlyRows([p(1, "done", { chat: "KesherAI#1 topic", report: "docs/research/gemini/r-1.md" })], new Set());
  assert.equal(row!.chat, "KesherAI#1 topic");
  assert.equal(row!.report, "r-1");
});
