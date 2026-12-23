/** Golden cases for agent/budget.rs and agent/projection.rs (K109). */
import { openToolOutput, pruneToolOutputs, statusSummary } from "../../../packages/agent/src/budget.js";
import { compactProjection, mustKeep, projectProviderHistory } from "../../../packages/agent/src/projection.js";
import { writeGolden } from "../golden.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
const user = (content: string) => ({ role: "user", content });
const calls = (content: string, ...list: Array<[string, string, object?]>) => ({ role: "assistant", content, toolCalls: list.map(([id, name, args]) => ({ id, name, arguments: args ?? {} })) });
const result = (id: string, name: string, content: string, more: object = {}) => ({ role: "tool", content, toolCallId: id, toolName: name, ...more });
const long = (word: string) => `---\n  ${word} first line שלום 😀\n${`${word} body\n`.repeat(80)}Exit code 1.`;
const numbered = (from: number, tail = "") => `${Array.from({ length: 30 }, (_, i) => `${from + i}  const x = ${i};`).join("\n")}${tail}`;

const history: any[] = [
  { role: "system", content: "sys" },
  user("task one"),
  calls("", ["a1", "read_file", { path: "./src\\a.ts" }], ["a2", "list_files", {}], ["a3", "run_command", { command: "t" }]),
  result("a1", "read_file", numbered(1)),
  result("a2", "list_files", long("list")),
  result("a3", "run_command", long("run"), { images: [{ mimeType: "image/png", data: "x" }], original: "whole" }),
  { role: "assistant", content: "did one" },
  user("task two"),
  calls("looking", ["b1", "read_file", { path: "src/a.ts" }], ["b2", "search", { q: "x" }], ["b3", "search", { q: "x" }], ["b4", "peek", {}]),
  result("b1", "read_file", numbered(1, "\n… 9 more lines: read on with offset 31")),
  result("b2", "search", long("hit")),
  result("b3", "search", long("hit")),
  result("b4", "peek", "Permission denied: nothing"),
  user("[KesherAI] a note"),
  calls("", ["c1", "search", { q: "y" }], ["c2", "read_file", { path: "b", offset: 3 }]),
  result("c1", "search", long("why")),
  result("c2", "read_file", numbered(3)),
  { role: "assistant", content: "did two" },
  user("task three"),
  calls("", ["d1", "search", { q: "y" }], ["d2", "read_file", { path: "b", offset: 3 }], ["d3", "search", { q: "z", full: true }]),
  result("d1", "search", long("changed")),
  result("d2", "read_file", numbered(3)),
  result("d3", "search", long("full")),
];

const cases: unknown[] = [{ fn: "history", in: history, out: null }];
for (const [keepTurns, pinned] of [[2, []], [1, []], [1, ["a3", "b2"]], [3, []]] as const) {
  const r = pruneToolOutputs(history, { keepTurns, pinned: new Set(pinned) });
  cases.push({ fn: "prune", in: { keepTurns, pinned }, out: r });
}
for (const o of [{}, { m: 2, step: 1 }, { m: 3, pinned: ["b2"], keepTasks: 0 }, { m: 1, tokens: 900, pinned: ["a1"] }, { tokens: 300, summary: "short" }, { modelId: "claude-haiku-5.5" }]) {
  const r = projectProviderHistory(history, { ...o, pinned: new Set((o as any).pinned ?? []) });
  cases.push({ fn: "project", in: o, out: { messages: r.messages, tokens: r.tokens, deduped: r.deduped, masked: r.masked, pruned: r.pruned, upTo: r.upTo } });
}
const noSystem = history.slice(1);
const c = compactProjection(noSystem, { tokens: 500, pinned: new Set(["c1"]) });
cases.push({ fn: "compact", in: { tokens: 500, pinned: ["c1"] }, out: { messages: c.messages, upTo: c.upTo, summary: c.checkpoint.summary } });
for (const from of [0, 5, 1e9]) cases.push({ fn: "open", in: from, out: openToolOutput(history, "a2", from) });
for (const text of ["a\n\nb", "one\r\n***\r\ntwo", "x".repeat(200)]) cases.push({ fn: "status", in: text, out: statusSummary(text) });
for (const text of ["fine", "the Token = 1", "tokens used", "bearer\ntoken", "-----BEGIN KEY", "Access Denied"]) cases.push({ fn: "keep", in: text, out: mustKeep(text) });
writeGolden("agent-budget", cases);
