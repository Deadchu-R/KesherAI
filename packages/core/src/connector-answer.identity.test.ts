import assert from "node:assert/strict";
import { test } from "node:test";
import { parseConnectorAnswer } from "@kesher/shared";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

// `parseConnectorAnswer` and its cleaners. The Rust side (kesher-tools/tests/connector_answer.rs) reads the same
// lines. Made-up data only.

const long = (c: string, n: number) => c.repeat(n);
const odd = "  a\r\n\tb\u0001\u007f\u009fc  ";
const a = (more: Record<string, unknown>) => ({ queryId: "q-1", ok: true, at: 5.9, ...more });

const step = { tool: ` read_file${odd}`, target: long("ט", 130), at: 2.5, error: true, reason: odd, fail: { side: "model", code: "bad-json2" } };
const steps = [step, { tool: "x" }, { tool: "y", fail: {} }, { tool: "z", fail: 3 }, { tool: "w", fail: { side: "A" } }, { tool: "v", fail: { side: ["ab"], code: null } }, { tool: "  " }, { at: 1 }, null, 4];
const row = { taskId: "t-1", title: odd, state: "running", executor: "codex", kind: "code", attention: "needs-you", attentionReason: "quota", overlaps: ["a", 3, "b c", "d", "e", "f", "g", "h"], queuePos: 1.7, steps: 0, estSteps: -1, estMinutes: "3", etaAt: 10, model: long("m", 80), updatedAt: 9 };
const rows = [row, { taskId: "t-2" }, { taskId: "t-3", state: null, executor: true, kind: "evil", attention: "idle", attentionReason: "stuck", title: 5 }, { taskId: "t-4", state: ["ok"], executor: {} }, { taskId: "t-5", state: long("s", 17), executor: "Claude" }, { taskId: "bad id" }, null, "x", []];
const review = { totalFiles: 3.2, added: 1, removed: "2", files: [{ path: long("p", 320), status: "modified", added: 2, removed: 1, binary: true }, { path: "" }, { path: "b" }, null, 7], diff: `+ a\r\n- b\t${long("d", 6100)}`, decision: " merged " };
const detail = { ...row, title: long("T", 250), branch: "wip/x", result: odd, cause: "c", startedAt: 1, endedAt: 2.9, tokens: 3, lineReason: long("r", 300), stepLog: [...Array.from({ length: 15 }, (_, i) => ({ tool: `t${i}`, at: i })), ...steps], review };
const approval = { conversationId: "c-1", requestId: "r-1", title: long("t", 130), tool: " ", preview: `one\r\ntwo\t\u0002${long("p", 800)}`, reason: odd, who: "agent", forWhile: true, locked: 1, editField: "command", at: "12:00" };
const category = { category: " security ", open: 2.9, estMinutes: 30, etaAt: 100, tasks: 1.5, taskMinutes: -1, itemMinutes: 2, highMinutes: 3.25, variance: 4, p90Sum: 5, waiting: 0, items: { S: 1.5, M: "2" }, coversRough: true };
const update = { installed: " 0.6.1 ", source: "git", latest: "0.6.2-rc.1", newer: true, building: "nope", buildEstMinutes: 12.8, buildReadyAt: 99, notes: [odd, "", 3, ...Array.from({ length: 9 }, (_, i) => `n${i}`)], installing: true, step: odd, error: "e", restartRequired: true, whenFree: true, holding: 5000, canForce: true, waits: [{ what: "chat", why: odd }, { why: "x" }, null, { what: "w" }], checkError: long("c", 300) };
const quota = { id: "claude", kind: "claude", group: "tasks", name: " Claude\n sub ", state: "ok", bars: [{ label: "5h", left: 2, resetAt: 5 }], readAt: 3 };
const job = { jobId: "j-1", kind: "video", state: "done", title: long("j", 120), outputs: 2.5, firstFile: "C:\\out\\a/ b.mp4 ", error: odd, canRetry: true };
const agents = [{ kind: "claude-code", state: "working", label: long("l", 70), task: { taskId: "t-1", title: "", steps: 2, estSteps: 3.5, now: step } }, { kind: "x2" }, { kind: "x", state: null, task: { taskId: "no good" } }, { kind: "x", state: "Working", task: { taskId: "t", now: {} } }, { kind: "Bad" }, { state: "off" }, null];

const inputs: unknown[] = [
  null, 1, "q", [], {}, { queryId: "bad id" }, { queryId: long("q", 65) }, { queryId: 7 },
  { queryId: "q" },
  a({ ok: "yes", text: `  ${odd}  ` }),
  a({ text: long("א", 24_100), at: -1 }),
  a({ text: "   " }),
  a({ tasks: rows }),
  a({ tasks: Array.from({ length: 33 }, (_, i) => ({ taskId: `t${i}` })) }),
  a({ tasks: "x", task: "x", approvals: {}, jobs: 1, agents: null, quotas: {} }),
  a({ task: detail }),
  a({ task: { taskId: "t-1", review: { files: "x", diff: 3 } } }),
  a({ task: { title: "no id" } }),
  a({ quotas: [quota, { id: "x" }, null] }),
  a({ approvals: [approval, { conversationId: "c", requestId: "bad id" }, null, { conversationId: "c", requestId: "r", locked: true }, ...Array.from({ length: 12 }, (_, i) => ({ conversationId: "c", requestId: `r${i}` }))], canAnswer: false }),
  a({ canAnswer: "yes", categoryEta: [category, { ...category, category: " " }, { ...category, open: -1 }, { category: "c", open: 0, estMinutes: 0, etaAt: 0, items: [1], coversRough: 1 }, null] }),
  a({ deadlinePlan: { at: 5.5, categories: [odd, "", 3, long("c", 50)], summary: [{ he: "ש", en: "s" }, { he: "x" }, null, "y"], assumptions: "x" } }),
  a({ deadlinePlan: {} }),
  a({ ask: { text: `line\r\n${long("t", 3100)}`, model: " ", ms: 700_000 } }),
  a({ ask: { text: "  ", error: odd, ms: -2 } }),
  a({ ask: {} }),
  a({ update }),
  a({ update: { installed: "1.2" } }),
  a({ update: { installed: "1.2.3+b_1" } }),
  a({ jobs: [job, { jobId: "j", state: "odd" }, { jobId: "j", state: "failed", kind: "x", firstFile: "a/" }, null, ...Array.from({ length: 12 }, (_, i) => ({ jobId: `j${i}`, state: "waiting" }))] }),
  a({ doc: `a\r\n\tb\u0003${long("d", 8100)}`, part: 2, parts: 3.5 }),
  a({ doc: "", part: 0, parts: 3 }),
  a({ doc: "x", part: 4, parts: 3 }),
  a({ doc: "x", part: 1, parts: 41 }),
  a({ agents }),
];

test("parseConnectorAnswer cases (Rust reads the same lines)", () => {
  const built = inputs.map((input) => ({ input, out: parseConnectorAnswer(input) }));
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("connector_answer", built);
  assert.deepEqual(readGolden("connector_answer").map((c) => JSON.stringify(c)), built.map((c) => JSON.stringify(c)));
});
