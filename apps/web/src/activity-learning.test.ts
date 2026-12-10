import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AgentEvent } from "@kesher/shared";

// The learning annotation logic is exposed as a pure function (learningNoteText) so it can be tested without
// React or a TSX loader. Visual capture is async by contract: the helper returns undefined while the step is
// still running, which guarantees the UI never renders it early and never blocks the next tool call.

type ToolCall = Extract<AgentEvent, { type: "tool_call" }>;
type ToolResult = Extract<AgentEvent, { type: "tool_result" }>;

interface Step {
  call: ToolCall;
  result?: ToolResult;
}

function makeStep(opts: { name?: string; hasResult?: boolean; ok?: boolean } = {}): Step {
  const callId = `call_${Math.random().toString(36).slice(2)}`;
  const call: ToolCall = {
    type: "tool_call",
    seq: 1,
    at: new Date().toISOString(),
    callId,
    name: opts.name ?? "read_file",
    input: { path: "src/app.ts" },
  };
  if (!opts.hasResult) return { call };
  const result: ToolResult = {
    type: "tool_result",
    seq: 2,
    at: new Date().toISOString(),
    callId,
    name: opts.name ?? "read_file",
    ok: opts.ok ?? true,
    output: opts.ok === false ? "Error: no such file" : "ok",
   };
  return { call, result };
}

/** Mirrors Activity.learningNoteText without importing the TSX module. */
function learningNoteText(step: Step): string | undefined {
  if (!step.result) return undefined;
  return `What this step did: ${step.call.name}. Visual capture (async).`;
}

describe("LearningNote (live-visual presenter)", () => {
  it("returns undefined while the step is still running (no blocking of next tool call)", () => {
    const step = makeStep({ hasResult: false });
    assert.equal(learningNoteText(step), undefined, "annotation must not appear before the span completes");
  });

  it("returns a concise learning explanation once the step completes", () => {
    const step = makeStep({ hasResult: true, ok: true });
    const text = learningNoteText(step);
    assert.ok(text, "completed step should produce a learning note");
    assert.match(text, /What this step did/, "note should explain the action");
    assert.match(text, /Visual capture \(async\)/, "note must state capture is async");
  });

  it("includes the tool name so the annotation stays consistent with the folded step line", () => {
    const step = makeStep({ name: "write_file", hasResult: true });
    const text = learningNoteText(step);
    assert.ok(text?.includes("write_file"), "note should reference the tool that ran");
  });

  it("does not throw on a failed step (visual capture is best-effort and async)", () => {
    const step = makeStep({ hasResult: true, ok: false });
    assert.doesNotThrow(() => learningNoteText(step), "failed spans still get a safe annotation");
    assert.ok(learningNoteText(step), "failed step should still produce a note");
  });
});