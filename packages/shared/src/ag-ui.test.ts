import { test } from "node:test";
import assert from "node:assert/strict";
import { AgUiStreamer, agUiFrame, agUiResumeAfter, type AgUiEvent } from "./ag-ui.js";
import type { AgentEvent } from "./agent.js";

const at = "2026-12-18T10:00:00.000Z";
const types = (evs: AgUiEvent[]) => evs.map((e) => e.type);

test("AG-UI: a streamed answer with a tool call opens and closes everything once", () => {
  const s = new AgUiStreamer("c1");
  const evs: AgentEvent[] = [
    { seq: 1, at, type: "user", text: "hi" },
    { seq: 0, at, type: "assistant_delta", turn: 1, text: "Hel" },
    { seq: 0, at, type: "assistant_delta", turn: 1, text: "lo" },
    { seq: 2, at, type: "tool_call", callId: "k1", name: "read_file", input: { path: "a.ts" } },
    { seq: 3, at, type: "tool_result", callId: "k1", name: "read_file", ok: true, output: "x" },
    { seq: 4, at, type: "assistant", turn: 2, text: "Done" },
    { seq: 5, at, type: "status", status: "idle" },
  ];
  const out = evs.flatMap((e) => s.map(e));
  assert.deepEqual(types(out), [
    "RUN_STARTED",
    "TEXT_MESSAGE_START", "TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_END",
    "TEXT_MESSAGE_START", "TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_CONTENT",
    "TEXT_MESSAGE_END", "TOOL_CALL_START", "TOOL_CALL_ARGS", "TOOL_CALL_END",
    "TOOL_CALL_RESULT",
    "TEXT_MESSAGE_START", "TEXT_MESSAGE_CONTENT", "TEXT_MESSAGE_END",
    "RUN_FINISHED",
  ]);
  const start = out.find((e) => e.type === "TOOL_CALL_START");
  assert.equal(start?.type === "TOOL_CALL_START" && start.parentMessageId, "a-c1-1");
});

test("AG-UI: the final answer after deltas only ends the message", () => {
  const s = new AgUiStreamer("c1");
  s.map({ seq: 0, at, type: "assistant_delta", turn: 3, text: "a" });
  assert.deepEqual(types(s.map({ seq: 7, at, type: "assistant", turn: 3, text: "a" })), ["TEXT_MESSAGE_END"]);
});

test("AG-UI: an error ends the run with RUN_ERROR; KesherAI events go out as CUSTOM", () => {
  const s = new AgUiStreamer("c1");
  const card = s.map({ seq: 1, at, type: "note", text: "n" });
  assert.deepEqual(card[1], { type: "CUSTOM", name: "note", value: { text: "n" }, timestamp: Date.parse(at) });
  const end = s.map({ seq: 2, at, type: "status", status: "error", message: "boom" });
  assert.equal(end[0].type === "RUN_ERROR" && end[0].message, "boom");
  assert.deepEqual(s.map({ seq: 3, at, type: "status", status: "idle" }), []);
});

test("AG-UI frames carry the seq for Last-Event-ID resume", () => {
  assert.equal(agUiFrame({ type: "TEXT_MESSAGE_END", messageId: "m" }, 5), 'id: 5\ndata: {"type":"TEXT_MESSAGE_END","messageId":"m"}\n\n');
  assert.ok(!agUiFrame({ type: "TEXT_MESSAGE_END", messageId: "m" }, 0).startsWith("id:"));
  assert.equal(agUiResumeAfter("12", "3"), 12);
  assert.equal(agUiResumeAfter(undefined, "3"), 3);
  assert.equal(agUiResumeAfter("x", undefined), 0);
});
