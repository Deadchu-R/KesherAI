import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, AgentMessage } from "@kesher/shared";
import { DISTILLED_MARK, RESTORE_TOOL, checkDistilled, clipForModel, distillOutput, distillSkip, distillTotals, openOriginal, type DistillAsk } from "./distill.js";
import { pruneToolOutputs } from "./budget.js";
import { AgentSession, type ModelTurn } from "./session.js";
import type { AgentTool } from "./tools.js";

/** A long test run: many passing lines, one failure with a file and line, and the exit line. */
const LOG = [
  ...Array.from({ length: 120 }, (_, i) => `ok ${i + 1} - passes case number ${i + 1} of the suite`),
  "not ok 121 - parses the header",
  "  Error: expected 3 got 4 at src/parse.ts:42:7",
  "# tests 121, pass 120, fail 1",
  "exit code 1",
].join("\n");

const fake = (answer: string | undefined): DistillAsk => async () => answer;
const signal = new AbortController().signal;
const base = { id: "c1", tool: "run_command", args: { command: "pnpm test" }, output: LOG, goal: "fix the failing test", signal };

test("skips short output, other tools, asked-for-full output and security output", () => {
  assert.equal(distillSkip("run_command", {}, "short", "x"), "short");
  assert.equal(distillSkip("read_file", {}, LOG, "x"), "tool");
  assert.equal(distillSkip("run_command", { full: true }, LOG, "x"), "asked-full");
  assert.equal(distillSkip("run_command", {}, LOG, "show me the full output"), "asked-full");
  assert.equal(distillSkip("run_command", {}, LOG, "תראה לי את הפלט המלא"), "asked-full");
  assert.equal(distillSkip("run_command", {}, `${LOG}\n-----BEGIN RSA PRIVATE KEY-----`, "x"), "security");
  assert.equal(distillSkip("run_command", {}, `${LOG}\nError: EACCES: permission denied, open '/x'`, "x"), "security");
  assert.equal(distillSkip("run_command", {}, `${LOG}\nAPI_KEY=abc`, "x"), "security");
  // A compiler's "Unexpected token" is not a secret.
  assert.equal(distillSkip("run_command", {}, `${LOG}\nSyntaxError: Unexpected token }`, "x"), undefined);
});

test("a good answer is used, with the exit line and a restore id", async () => {
  const r = await distillOutput({ ...base, ask: fake("not ok 121 - parses the header\nError: expected 3 got 4 at src/parse.ts:42:7") });
  assert.equal(r.step, "distilled");
  assert.ok(r.content.startsWith(`${DISTILLED_MARK} c1:`));
  assert.match(r.content, /full_output id "c1"/);
  assert.match(r.content, /src\/parse\.ts:42:7/);
  assert.ok(r.content.endsWith("exit code 1"));
  assert.ok(r.content.length < LOG.length / 4);
});

test("low quality, no model or a model error passes the output unchanged", async () => {
  // An invented path.
  let r = await distillOutput({ ...base, ask: fake("not ok 121 - parses the header in src/other.ts:9") });
  assert.equal(r.content, LOG);
  assert.equal(r.step, "passed");
  assert.match(r.reason ?? "", /invented path/);
  // The error lines were dropped.
  r = await distillOutput({ ...base, ask: fake("Some tests failed.") });
  assert.equal(r.content, LOG);
  assert.equal(r.reason, "no error line kept");
  // No model.
  r = await distillOutput({ ...base, ask: fake(undefined) });
  assert.deepEqual([r.content, r.reason], [LOG, "no local model"]);
  // The model threw.
  r = await distillOutput({ ...base, ask: async () => { throw new Error("down"); } });
  assert.equal(r.content, LOG);
  assert.match(r.reason ?? "", /model error: down/);
  // Skipped outputs never reach the model and record no step.
  let asked = false;
  r = await distillOutput({ ...base, args: { command: "pnpm test", full: true }, ask: async () => ((asked = true), "x") });
  assert.equal(asked, false);
  assert.equal(r.step, undefined);
  assert.equal(checkDistilled("", LOG), "empty");
  assert.equal(checkDistilled(LOG, LOG), "not shorter");
});

test("the model reads the start and the end of a very long output", () => {
  const long = `HEAD\n${"x".repeat(100_000)}\nTAIL`;
  const c = clipForModel(long, 3000);
  assert.ok(c.startsWith("HEAD") && c.endsWith("TAIL") && c.length < 3100);
});

test("openOriginal greps, tails and pages the original", () => {
  const messages: AgentMessage[] = [{ role: "tool", toolCallId: "c1", toolName: "run_command", content: "short", original: LOG }];
  assert.equal(openOriginal(messages, "c1", { grep: "not ok" }), "121: not ok 121 - parses the header");
  assert.equal(openOriginal(messages, "c1", { tail_lines: 1 }), "exit code 1");
  assert.equal(openOriginal(messages, "c1"), LOG);
  assert.equal(openOriginal(messages, "c1", { grep: "(" }), "(no matching lines)");
  assert.throws(() => openOriginal(messages, "c2"), /No distilled output/);
});

test("the original is never sent to a model", () => {
  const messages: AgentMessage[] = [{ role: "user", content: "go" }, { role: "tool", toolCallId: "c1", toolName: "run_command", content: "short", original: LOG }];
  assert.equal(pruneToolOutputs(messages).messages[1]!.original, undefined);
});

test("totals count saved characters, passes and restores", () => {
  const at = "2026-12-04T00:00:00.000Z";
  const ev = (step: "distilled" | "passed" | "restored", chars: number, kept: number): AgentEvent => ({ type: "distill", callId: "c", tool: "run_command", step, chars, kept, seq: 1, at });
  const t = distillTotals([ev("distilled", 5000, 400), ev("passed", 5000, 5000), ev("restored", 5000, 400), { type: "user", text: "hi", seq: 2, at }]);
  assert.deepEqual(t, { distilled: 1, passed: 1, restored: 1, savedChars: 4600 });
});

test("a session distills a long command output, and full_output gives the original back once counted", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "kesher-distill-"));
  const runCommand: AgentTool = { spec: { name: "run_command", description: "run", inputSchema: { type: "object", properties: {} } }, risk: "read", run: async () => ({ output: LOG }) };
  const seen: string[][] = [];
  const script = [
    { text: "", toolCalls: [{ id: "c1", name: "run_command", arguments: { command: "pnpm test" } }] },
    { text: "", toolCalls: [{ id: "c2", name: RESTORE_TOOL, arguments: { id: "c1", grep: "Error" } }] },
    { text: "", toolCalls: [{ id: "c3", name: RESTORE_TOOL, arguments: { id: "c1", tail_lines: 2 } }] },
    { text: "Done.", toolCalls: [] },
  ];
  const model: ModelTurn = async (req) => {
    seen.push(req.tools.map((t) => t.name));
    return script.shift() ?? { text: "Done.", toolCalls: [] };
  };
  const asks: string[] = [];
  const session = new AgentSession({ id: "s", modelId: "m", model, mode: "auto", workspace, tools: [runCommand], systemPrompt: "sys", distill: () => ({ ask: async (r) => (asks.push(r.user), "not ok 121 - parses the header\nError: expected 3 got 4 at src/parse.ts:42:7") }) });
  session.send("fix the failing test");
  await new Promise<void>((resolve) => {
    const on = (e: AgentEvent) => {
      if (e.type === "assistant" && e.text === "Done.") {
        session.off("event", on);
        resolve();
      }
    };
    session.on("event", on);
  });
  assert.equal(asks.length, 1);
  assert.match(asks[0]!, /Agent's goal: fix the failing test/);
  const stored = session.messages.find((m) => m.toolCallId === "c1")!;
  assert.ok(stored.content.startsWith(DISTILLED_MARK));
  assert.equal(stored.original, LOG);
  // The restore tool is offered once a distilled output exists, and gives exact lines.
  assert.ok(seen[1]!.includes(RESTORE_TOOL));
  assert.equal(session.messages.find((m) => m.toolCallId === "c2")!.content, "122:   Error: expected 3 got 4 at src/parse.ts:42:7");
  const d = session.events.filter((e) => e.type === "distill");
  assert.deepEqual(d.map((e) => e.type === "distill" && e.step), ["distilled", "restored"]);
});

test("with the setting off nothing changes", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "kesher-distill-"));
  const runCommand: AgentTool = { spec: { name: "run_command", description: "run", inputSchema: { type: "object", properties: {} } }, risk: "read", run: async () => ({ output: LOG }) };
  const script = [{ text: "", toolCalls: [{ id: "c1", name: "run_command", arguments: { command: "pnpm test" } }] }, { text: "Done.", toolCalls: [] }];
  const model: ModelTurn = async () => script.shift() ?? { text: "Done.", toolCalls: [] };
  const session = new AgentSession({ id: "s", modelId: "m", model, mode: "auto", workspace, tools: [runCommand], systemPrompt: "sys", distill: () => undefined });
  session.send("go");
  await new Promise<void>((resolve) => {
    const on = (e: AgentEvent) => {
      if (e.type === "assistant" && e.text === "Done.") {
        session.off("event", on);
        resolve();
      }
    };
    session.on("event", on);
  });
  const stored = session.messages.find((m) => m.toolCallId === "c1")!;
  assert.equal(stored.content, LOG);
  assert.equal(stored.original, undefined);
});
