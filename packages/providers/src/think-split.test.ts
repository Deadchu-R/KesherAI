import { test } from "node:test";
import assert from "node:assert/strict";
import { ThinkSplitter } from "./think-split.js";

test("think-split: plain text with no think tags goes to the reply", () => {
  const s = new ThinkSplitter();
  assert.deepEqual(s.push("hello "), { text: "hello ", reasoning: "" });
  assert.deepEqual(s.push("world"), { text: "world", reasoning: "" });
  assert.deepEqual(s.flush(), { text: "", reasoning: "" });
});

test("think-split: a full think block in one chunk splits into thinking and reply", () => {
  const s = new ThinkSplitter();
  assert.deepEqual(s.push("<think>plan it</think>answer"), { text: "answer", reasoning: "plan it" });
  assert.deepEqual(s.flush(), { text: "", reasoning: "" });
});

test("think-split: a think tag split across two chunks is held back and completed", () => {
  const s = new ThinkSplitter();
  // "<thi" could start "<think>", so it is held and not emitted yet.
  assert.deepEqual(s.push("a<thi"), { text: "a", reasoning: "" });
  assert.deepEqual(s.push("nk>x</think>y"), { text: "y", reasoning: "x" });
  assert.deepEqual(s.flush(), { text: "", reasoning: "" });
});

test("think-split: flush emits a held tag that never completed as reply text", () => {
  const s = new ThinkSplitter();
  assert.deepEqual(s.push("done<thi"), { text: "done", reasoning: "" });
  assert.deepEqual(s.flush(), { text: "<thi", reasoning: "" });
});

test("think-split: flush emits a held closing tag as thinking when the stream started inside", () => {
  const s = new ThinkSplitter(true);
  assert.deepEqual(s.push("unfinished<"), { text: "", reasoning: "unfinished" });
  assert.deepEqual(s.flush(), { text: "", reasoning: "<" });
});
