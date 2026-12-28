import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentEvent, AgentMessage } from "@kesher/shared";
import { shareText } from "./shared-text.js";

test("a chat read from disk reads the same after its texts are shared", () => {
  const long = "a line of output ".repeat(20);
  const at = "2026-12-28T00:00:00.000Z";
  const events: AgentEvent[] = [
    { seq: 1, at, type: "tool_call", callId: "c1", name: "write_file", input: { path: "a.ts", content: long } },
    { seq: 2, at, type: "tool_result", callId: "c1", name: "write_file", ok: true, output: long },
    { seq: 3, at, type: "assistant", turn: 1, text: long },
  ];
  // Parsed apart, as from the chat's file; one output differs (a note after it) and must stay as it is.
  const messages = JSON.parse(
    JSON.stringify([
      { role: "assistant", content: long, toolCalls: [{ id: "c1", name: "write_file", arguments: { path: "a.ts", content: long, other: 1 } }] },
      { role: "tool", toolCallId: "c1", content: `${long}\n\nnote` },
      { role: "tool", toolCallId: "c1", content: long },
      { role: "user", content: long },
    ]),
  ) as AgentMessage[];
  const before = JSON.stringify({ events, messages });
  shareText(events, messages);
  assert.equal(JSON.stringify({ events, messages }), before);
});
