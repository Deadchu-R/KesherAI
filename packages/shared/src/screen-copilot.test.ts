import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SCREEN_ACTION_VERBS,
  SCREEN_MCP_TOOLS,
  ScreenActionSchema,
  decodeAgUiSse,
  decodeScreenAction,
  encodeAgUiSse,
  encodeScreenAction,
  parseScreenMcpCall,
  validateAgUiStream,
  type AgUiEvent,
  type ScreenAction,
} from "./screen-copilot.js";

const t = { point: { x: 10, y: 20 } };
const n = { nodeId: "btn-send", label: "Send" };

/** One valid sample per verb. */
const samples: ScreenAction[] = [
  { id: "1", verb: "click", target: t, button: "left" },
  { id: "2", verb: "double_click", target: n },
  { id: "3", verb: "right_click", target: t },
  { id: "4", verb: "hover", target: n },
  { id: "5", verb: "drag", from: t, to: { point: { x: 50, y: 60 } } },
  { id: "6", verb: "scroll", direction: "down", amount: 3 },
  { id: "7", verb: "type", text: "שלום world", target: n },
  { id: "8", verb: "key", key: "Enter" },
  { id: "9", verb: "hotkey", keys: ["Control", "s"] },
  { id: "10", verb: "focus", target: n },
  { id: "11", verb: "select", target: n, value: "he" },
  { id: "12", verb: "open_app", app: "notepad" },
  { id: "13", verb: "open_url", url: "https://example.com/a?b=1" },
  { id: "14", verb: "wait", ms: 500 },
  { id: "15", verb: "screenshot", region: { x: 0, y: 0, w: 100, h: 50 } },
  { id: "16", verb: "read_text", target: n },
  { id: "17", verb: "done", summary: "sent", confirm: true, reason: "the user asked" },
];

test("there are exactly 17 distinct verbs and every one has a sample", () => {
  assert.equal(SCREEN_ACTION_VERBS.length, 17);
  assert.equal(new Set(SCREEN_ACTION_VERBS).size, 17);
  assert.deepEqual(samples.map((s) => s.verb), [...SCREEN_ACTION_VERBS]);
});

test("every verb round-trips through JSON unchanged", () => {
  for (const s of samples) {
    const text = encodeScreenAction(s);
    assert.deepEqual(decodeScreenAction(text), s, s.verb);
  }
});

test("bad actions are refused", () => {
  assert.equal(decodeScreenAction("not json"), undefined);
  assert.equal(decodeScreenAction(JSON.stringify({ id: "x", verb: "fly" })), undefined);
  assert.equal(ScreenActionSchema.safeParse({ id: "x", verb: "click", target: {} }).success, false, "target needs a point or node");
  assert.equal(ScreenActionSchema.safeParse({ id: "x", verb: "key" }).success, false);
  assert.equal(ScreenActionSchema.safeParse({ id: "x", verb: "hotkey", keys: ["a"] }).success, false);
  assert.equal(ScreenActionSchema.safeParse({ id: "x", verb: "wait", ms: 120_000 }).success, false);
  assert.equal(ScreenActionSchema.safeParse({ id: "x", verb: "open_url", url: "nope" }).success, false);
  assert.equal(ScreenActionSchema.safeParse({ id: "x", verb: "key", key: "a", extra: 1 }).success, false, "unknown fields are refused");
  assert.throws(() => encodeScreenAction({ id: "", verb: "key", key: "a" }));
});

const stream: AgUiEvent[] = [
  { type: "RUN_STARTED", threadId: "th", runId: "r1", timestamp: 1 },
  { type: "TEXT_MESSAGE_START", messageId: "m1", role: "assistant" },
  { type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "I can send it." },
  { type: "TEXT_MESSAGE_END", messageId: "m1" },
  { type: "CUSTOM", name: "screen.suggestion", value: { id: "s1", text: "Send the mail?", actions: [samples[0]], confidence: 0.8 } },
  { type: "TOOL_CALL_START", toolCallId: "c1", toolCallName: "screen_act" },
  { type: "TOOL_CALL_ARGS", toolCallId: "c1", delta: JSON.stringify({ action: samples[7] }) },
  { type: "TOOL_CALL_END", toolCallId: "c1" },
  { type: "CUSTOM", name: "screen.action", value: samples[7] },
  { type: "STATE_SNAPSHOT", snapshot: { app: "mail" } },
  { type: "STATE_DELTA", delta: [{ op: "replace", path: "/app", value: "browser" }] },
  { type: "RUN_FINISHED", threadId: "th", runId: "r1" },
];

test("a full AG-UI stream validates and round-trips through SSE", () => {
  const res = validateAgUiStream(stream);
  assert.equal(res.ok, true);
  const sse = encodeAgUiSse(stream);
  assert.ok(sse.startsWith("data: {"));
  assert.deepEqual(decodeAgUiSse(sse), { ok: true, events: stream });
});

test("broken streams are refused with the event index", () => {
  assert.deepEqual(validateAgUiStream(stream.slice(1)), { ok: false, error: "stream must start with RUN_STARTED", index: 0 });
  assert.equal(validateAgUiStream(stream.slice(0, -1)).ok, false, "no end");
  const unclosed = [stream[0], stream[1], stream[11]];
  assert.deepEqual(validateAgUiStream(unclosed), { ok: false, error: "run finished with open messages or tool calls", index: 2 });
  const orphan = [stream[0], { type: "TOOL_CALL_ARGS", toolCallId: "zz", delta: "{}" }, stream[11]];
  assert.equal((validateAgUiStream(orphan) as { index: number }).index, 1);
  const badCustom = [stream[0], { type: "CUSTOM", name: "screen.action", value: { id: "x", verb: "fly" } }, stream[11]];
  assert.deepEqual(validateAgUiStream(badCustom), { ok: false, error: "bad screen.action value", index: 1 });
  const after = [...stream, { type: "RUN_STARTED", threadId: "th", runId: "r2" }];
  assert.equal((validateAgUiStream(after) as { index: number }).index, stream.length);
  const errorRun = [stream[0], stream[1], { type: "RUN_ERROR", message: "capture failed" }];
  assert.equal(validateAgUiStream(errorRun).ok, true, "RUN_ERROR may end a run with open messages");
  assert.deepEqual(decodeAgUiSse("data: {oops\n\n"), { ok: false, error: "bad JSON", index: 0 });
});

test("MCP screen-context tools list JSON Schemas and validate calls", () => {
  assert.deepEqual(SCREEN_MCP_TOOLS.map((x) => x.name), ["screen_capture", "screen_a11y_tree", "screen_changes", "screen_active_window", "screen_act"]);
  for (const tool of SCREEN_MCP_TOOLS) {
    assert.equal(tool.inputSchema.type, "object", tool.name);
    assert.deepEqual(JSON.parse(JSON.stringify(tool)), tool, "the definition is plain JSON");
  }
  assert.deepEqual(parseScreenMcpCall("screen_capture", { display: 0 }), { ok: true, name: "screen_capture", args: { display: 0 } });
  assert.deepEqual(parseScreenMcpCall("screen_active_window", undefined), { ok: true, name: "screen_active_window", args: {} });
  for (const s of samples) {
    const wire = JSON.parse(JSON.stringify({ action: s }));
    assert.deepEqual(parseScreenMcpCall("screen_act", wire), { ok: true, name: "screen_act", args: { action: s } }, s.verb);
  }
  assert.equal(parseScreenMcpCall("screen_changes", {}).ok, false);
  assert.equal(parseScreenMcpCall("screen_act", { action: { id: "x", verb: "fly" } }).ok, false);
  assert.deepEqual(parseScreenMcpCall("toString", {}), { ok: false, error: "unknown tool toString" });
});
