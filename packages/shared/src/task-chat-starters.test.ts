import { test } from "node:test";
import assert from "node:assert/strict";
import { TASK_CHAT_STARTERS, applyStarter, starterCaret } from "./task-chat-starters.js";

test("the board's five starters, each with Hebrew and English", () => {
  assert.deepEqual(TASK_CHAT_STARTERS.map((s) => s.id), ["add", "run", "queue", "move", "stop"]);
  for (const s of TASK_CHAT_STARTERS) assert.ok(s.label.he && s.label.en && s.text.he && s.text.en);
});

test("the caret goes into the gap for the task's name, else at the end", () => {
  assert.equal(starterCaret("Move  to "), 5);
  assert.equal(starterCaret("Run "), 4);
});

test("a starter keeps what is already typed", () => {
  assert.deepEqual(applyStarter("", "Run "), { text: "Run ", caret: 4 });
  assert.deepEqual(applyStarter("hello  ", "Move  to "), { text: "hello\nMove  to ", caret: 11 });
});
