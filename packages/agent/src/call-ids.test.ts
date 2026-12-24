import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentMessage } from "@kesher/shared";
import { openToolOutput, supersededReads } from "./budget.js";
import { uniqueCallIds } from "./call-ids.js";

test("a server that reuses call_0 on every answer still gets one id per call", () => {
  const messages: AgentMessage[] = [{ role: "user", content: "task" }];
  for (const [path, text] of [["a.ts", "first file"], ["b.ts", "second file"], ["c.ts", "third file"]] as const) {
    const [call] = uniqueCallIds(messages, [{ id: "call_0", name: "read_file", arguments: { path } }]);
    messages.push({ role: "assistant", content: "", toolCalls: [call!] });
    messages.push({ role: "tool", toolCallId: call!.id, toolName: "read_file", content: text });
  }
  const ids = messages.flatMap((m) => (m.toolCallId ? [m.toolCallId] : []));
  assert.equal(new Set(ids).size, 3);
  assert.equal(ids[0], "call_0");
  assert.equal(supersededReads(messages).size, 0);
  assert.equal(openToolOutput(messages, ids[2]!), "third file");
});

test("two calls of one answer with the same id are told apart, and new ids are left alone", () => {
  const calls = uniqueCallIds([], [{ id: "x", name: "search", arguments: {} }, { id: "x", name: "search", arguments: {} }, { id: "y", name: "search", arguments: {} }]);
  assert.equal(calls[0]!.id, "x");
  assert.equal(calls[2]!.id, "y");
  assert.match(calls[1]!.id, /^[a-zA-Z0-9]{9}$/);
});
