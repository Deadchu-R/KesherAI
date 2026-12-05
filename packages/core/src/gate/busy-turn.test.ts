import { test } from "node:test";
import assert from "node:assert/strict";
import { busyGateTurn, busyLine } from "./busy-turn.js";

test("light mode: with no small-model turn the answer is a fixed busy line in the message's language, no tool", async () => {
  assert.match(busyLine("מה מזג האוויר?"), /עסוק/);
  assert.match(busyLine("what is the weather?"), /busy/);
  const turn = busyGateTurn("hello");
  assert.deepEqual([...turn.tools], []);
  const seen: string[] = [];
  const r = await turn.model({ messages: [], tools: [] }, new AbortController().signal, (d) => seen.push(d));
  assert.equal(r.text, busyLine("hello"));
  assert.deepEqual(r.toolCalls, []);
  assert.deepEqual(seen, [r.text]);
});
