import { test } from "node:test";
import assert from "node:assert/strict";
import { selfWorkThinking } from "./task-inbox.js";

test("self-work runs: a local model thinks low by default; the setting and other models are respected", () => {
  assert.equal(selfWorkThinking("llamacpp/Qwen3.8-27B-Q4", undefined), "low");
  assert.equal(selfWorkThinking("main/llamacpp/Qwen3.8-27B-Q4", "high"), "high");
  assert.equal(selfWorkThinking("llamacpp/Qwen3.8-27B-Q4", ""), undefined);
  assert.equal(selfWorkThinking("agent/claude-code", "low"), undefined);
  assert.equal(selfWorkThinking(undefined, "low"), undefined);
});
