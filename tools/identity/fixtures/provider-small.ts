/** Golden cases for provider_small.rs (KS3.3): claude-quota-cost.ts, claude-status.ts, openrouter-free.ts. Made-up data only. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseClaudeStatus } from "../../../packages/shared/src/claude-status.js";
import type { ClaudeQuota } from "../../../packages/shared/src/claude-code.js";
import type { RunRecord } from "../../../packages/shared/src/quota-cost.js";
import { quotaCostRecorder } from "../../../packages/core/src/claude-quota-cost.js";
import { ClaudeStatusReader } from "../../../packages/core/src/claude-status.js";
import { fetchFreeUsage, nextUtcMidnight } from "../../../packages/core/src/openrouter-free.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const T = Date.parse("2026-03-10T08:00:00Z");
const M = 60_000;
const win = (usedPercentage: number, resetsAt = T + 5 * 3_600_000) => ({ usedPercentage, resetsAt });
const q = (min: number, five?: object, week?: object) => ({ at: T + min * M, ...(five ? { fiveHour: five } : {}), ...(week ? { sevenDay: week } : {}) }) as unknown as ClaudeQuota;
const task: RunRecord = { runBy: "claude", status: "running", startedAt: T };
const done: RunRecord = { runBy: "opus", status: "done", startedAt: T + 10 * M, endedAt: T + 50 * M, codingRuns: [{ agent: "claude", at: T + 50 * M, ms: 45 * M }, { agent: "other", at: T, ms: 5 }, { agent: "claude", at: T - 600 * M, ms: M }] };
const none: RunRecord = { runBy: "local", status: "running", startedAt: T };
type Step = { quota?: ClaudeQuota; tasks: RunRecord[]; now: number };
const step = (quota: ClaudeQuota | undefined, tasks: RunRecord[], min: number): Step => ({ ...(quota ? { quota } : {}), tasks, now: T + min * M });
const week = (p: number) => win(p, T + 100 * 3_600_000);
const sequences: { file: string | null; steps: Step[] }[] = [
  { file: null, steps: [step(undefined, [task], 1), step(q(0, win(10), week(1)), [task], 1), step(q(30, win(14), week(1.5)), [task], 30), step(q(30, win(99)), [task], 31), step(q(75, win(19), week(3.2)), [task, done], 75), step(undefined, [done], 76)] },
  { file: null, steps: [step(q(0, win(10)), [none], 0), step(q(60, win(30)), [none], 60), step(q(300, win(50)), [task], 300), step(q(360, win(2, T + 10 * 3_600_000)), [task], 360), step(q(420, win(1, T + 10 * 3_600_000)), [task], 420), step(q(480, win(9, T + 10 * 3_600_000 + M)), [task], 480), step(q(540, {}), [task], 540), step(q(600, win(12, T + 10 * 3_600_000)), [task], 600)] },
  { file: "not json", steps: [step(q(0), [], 0)] },
  { file: "null", steps: [step(undefined, [], 0)] },
  { file: '{"samples":[{"at":"1"},null,{"at":1773129600000,"fiveHour":{"usedPercentage":5,"resetsAt":1773147600000},"extra":"א"}],"runs":[{"startedAt":1773129600000,"endedAt":1773133200000,"x":1},{"startedAt":1},7]}', steps: [step(undefined, [], 0), step(q(90, win(25)), [], 90)] },
  { file: '{"samples":{},"runs":"no"}', steps: [step(undefined, [done], 0)] },
];
const dir = mkdtempSync(join(tmpdir(), "kesher-provider-small-"));
for (const [i, s] of sequences.entries()) {
  const file = join(dir, `q${i}`, "history.json");
  if (s.file !== null) {
    quotaCostRecorder(join(dir, `q${i}`, "seed.json"))(q(0), [], T); // makes the folder
    writeFileSync(file, s.file);
  }
  const record = quotaCostRecorder(file);
  const out = s.steps.map((x) => {
    const measure = record(x.quota, x.tasks, x.now);
    let saved: string | null = null;
    try {
      saved = readFileSync(file, "utf8");
    } catch {
      // Nothing saved yet.
    }
    return { measure, saved };
  });
  add("quota", s, out);
}
rmSync(dir, { recursive: true, force: true });

const agent = { id: "a_1", title: "  Port   the\n\tparser  ", model: "m", startedAt: 5.9, state: "running" };
const statuses = [
  "", "x", "null", "[]", "{}", '{"agents":{}}', '{"agents":[]}',
  JSON.stringify({ updatedAt: 12.7, agents: [agent, null, 1, "s", [], { ...agent, id: "bad id" }, { ...agent, id: "i".repeat(41) }, { ...agent, state: "gone" }, { ...agent, startedAt: 0.5 }, { ...agent, startedAt: "5" }, { ...agent, startedAt: -1 }] }),
  JSON.stringify({ updatedAt: -3, agents: [{ ...agent, id: "b", title: "", model: 4, updatedAt: 0.2, lastNote: "   " }, { ...agent, id: "c", title: "א".repeat(130), model: "m".repeat(50), updatedAt: 99, lastNote: `\u00a0${"note ".repeat(60)}`, state: "done", extra: 1 }] }),
  JSON.stringify({ agents: Array.from({ length: 33 }, (_, i) => ({ ...agent, id: `n${i}`, state: "failed" })) }),
];
for (const text of statuses) add("status", text, parseClaudeStatus(text));

const good = statuses[7]!;
const reads: (null | [string | null, string | null])[] = [
  null, [null, null], ["", good], ["not a sha", good], ["abc", good], ["ABCDEF1234\n", good], ["abcdef1234", "changed but cached"], ["1234567", null], ["1234567", "bad"], ["1234567", good], ["7654321", good], ["g".repeat(10), good], ["a".repeat(65), good],
];
let answers: [string | null, string | null] | null = null;
const reader = new ClaudeStatusReader(() =>
  answers === null
    ? undefined
    : async (args) => {
        const a = args[0] === "rev-parse" ? answers![0] : answers![1];
        if (a === null) throw new Error("git failed");
        return a;
      },
);
for (const read of reads) {
  answers = read;
  add("read", read, await reader.read());
}

for (const now of [0, 1, T, T + 0.7, Date.parse("2026-12-31T23:59:59.999Z"), Date.parse("2028-02-28T00:00:00Z")]) add("midnight", now, nextUtcMidnight(now));

const answer = (f: unknown) => JSON.stringify({ data: { free_model_daily_requests: f } });
const bodies: [number, string | null][] = [
  [200, answer({ used: 3, limit: 50, remaining: 47 })], [200, answer({ used: -2, limit: 50 })], [200, answer({ used: 60, limit: 50 })], [200, answer({ used: 1.5, limit: 50, remaining: -4 })], [200, answer({ used: 1, limit: 9, remaining: "3" })],
  [200, answer({ used: "1", limit: 9 })], [200, answer({ used: 1 })], [200, answer(null)], [200, JSON.stringify({ data: null, free_model_daily_requests: { used: 1, limit: 2 } })], [200, JSON.stringify({ data: { free_model_daily_requests: null }, free_model_daily_requests: { used: 2, limit: 3 } })],
  [200, "null"], [200, "7"], [200, "{}"], [200, "<html>"], [200, '{"data":{"free_model_daily_requests":{"used":1e400,"limit":2}}}'], [204, ""], [299, answer({ used: 1, limit: 2 })], [300, answer({ used: 1, limit: 2 })], [401, answer({ used: 1, limit: 2 })], [500, null],
];
for (const [status, body] of bodies) {
  let sent: unknown;
  const fake = (async (url: string, init: { headers: Record<string, string> }) => {
    sent = [url, init.headers.authorization];
    if (body === null) throw new Error("no connection");
    return { ok: status >= 200 && status < 300, json: async () => JSON.parse(body) as unknown };
  }) as unknown as typeof fetch;
  const usage = await fetchFreeUsage("made-up-key", fake, "http://127.0.0.1:9/api");
  add("free", [status, body], { sent, usage: usage ?? null });
}

writeGolden("provider-small", cases);
