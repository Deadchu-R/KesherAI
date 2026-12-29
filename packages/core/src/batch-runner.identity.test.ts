import assert from "node:assert/strict";
import { test } from "node:test";
import type { BatchPoll, BatchProvider } from "@kesher/providers";
import type { InboxTaskView } from "@kesher/shared";
import { BATCH_GIVE_UP_MS, BATCH_MODELS, BATCH_POLL_MS, BATCH_PRICE_FACTOR, BATCH_RETRY_MS, BATCH_SEND_GIVE_UP_MS, BatchRunner, batchProvidersFrom, cleanBatchSaved, RESEARCH_SYSTEM } from "./batch-runner.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const T = 1_795_000_000_000;
const task = (id: string, over: Record<string, unknown> = {}) => ({ id, title: `Research ${id}`, goal: "Compare queue libraries", kind: "research", status: "waiting", runBy: "ghostcli", risk: "low", allowedPaths: [], ...over });

interface Step {
  at: number;
  enabled?: boolean;
  keys?: string[];
  submitFail?: string;
  holdFail?: string;
  /** Another writer starts these tasks before the hold decides. */
  stolen?: string[];
  polls?: (BatchPoll | { fail: string })[];
}
interface Script {
  tasks: Record<string, unknown>[];
  saved?: unknown;
  steps: Step[];
}

const ALL = ["anthropic", "gemini"];
const ended = (results: unknown[]) => ({ state: "ended", results }) as unknown as BatchPoll;
const open = (o: Record<string, unknown> = {}) => ({ provider: "anthropic", id: "b-1", taskIds: ["r-1", "r-2"], model: "m", at: T, ...o });
const waiting = [task("r-1", { status: "waiting-batch" }), task("r-2", { status: "waiting-batch" })];

const SCRIPTS: Script[] = [
  { tasks: [task("r-1")], steps: [{ at: T, enabled: false, keys: ALL }, { at: T, keys: [] }] },
  { tasks: [
    task("r-1"), task("r-2", { sensitivity: { level: "sensitive", reasons: ["word: password"] } }), task("r-3", { priority: "high" }), task("r-4", { kind: "code" }), task("r-5", { onlyThis: true }),
    task("r-6", { goal: "private: a made-up number" }), task("r-7", { status: "running" }), task("r-8", { status: "queued", runBy: "opus", note: "was queued" }), task("r-9", { status: "queued" }),
    task("r-10", { handoff: { to: "x" } }), task("r-11", { runBy: "gemini", status: "deferred-quota" }), task("r-12", { goal: "rotate the auth token" }), task("r-13", { title: "מחקר" }),
  ], steps: [{ at: T, keys: ALL }, { at: T + 1000, keys: ALL }] },
  { tasks: [task("r-1", { runBy: "gemini" }), task("r-2")], steps: [{ at: T, keys: ["gemini"] }] },
  { tasks: Array.from({ length: 52 }, (_, i) => task(`r-${i}`)), steps: [{ at: T, keys: ALL }] },
  { tasks: [task("r-1", { note: "n" }), task("r-2")], steps: [{ at: T, keys: ALL, submitFail: "offline ".repeat(60) }, { at: T + BATCH_RETRY_MS - 1, keys: ALL }, { at: T + BATCH_RETRY_MS + 1, keys: ALL }] },
  { tasks: [task("r-1")], steps: [{ at: T, keys: ALL, holdFail: "locked" }] },
  { tasks: [task("r-1"), task("r-2")], steps: [{ at: T, keys: ALL, stolen: ["r-1"] }, { at: T + 1, keys: ALL, stolen: ["r-2"] }] },
  { tasks: waiting, saved: { open: [open({ sending: true, was: { "r-1": "queued" } })] }, steps: [{ at: T + BATCH_SEND_GIVE_UP_MS }, { at: T + BATCH_SEND_GIVE_UP_MS + 1 }] },
  { tasks: waiting, saved: { open: [open()] }, steps: [
    { at: T + 1, keys: ALL, polls: [{ state: "running" } as BatchPoll] }, { at: T + 2, keys: ALL }, { at: T + 2 + BATCH_POLL_MS, keys: [] }, { at: T + 3 + 2 * BATCH_POLL_MS, keys: ALL, polls: [{ fail: "net" }] },
    { at: T + BATCH_GIVE_UP_MS + 1, keys: ALL, polls: [{ state: "running" } as BatchPoll] },
  ] },
  { tasks: waiting, saved: { open: [open()], batchTokens: 5, batchSavedUsd: 0.00001 }, steps: [{ at: T + 1, keys: ALL, polls: [ended([{ id: "r-1", ok: true, text: "A report", inputTokens: 1234, outputTokens: 5678 }, { id: "#1", ok: false, error: "too long ".repeat(80) }])] }] },
  { tasks: waiting, saved: { open: [open({ provider: "gemini" })] }, steps: [{ at: T + 1, keys: ALL, polls: [ended([{ id: "#0", ok: true, text: "" }, { id: "#1", ok: true, text: "second" }, { id: "#9", ok: true, text: "?" }])] }] },
  { tasks: waiting, saved: { open: [open()] }, steps: [{ at: T + 1, keys: ALL, polls: [{ state: "expired" } as unknown as BatchPoll] }] },
  { tasks: waiting, saved: { open: [open()] }, steps: [{ at: T + 1, keys: ALL, polls: [{ state: "failed", error: "quota" } as unknown as BatchPoll] }] },
  { tasks: [task("r-1", { status: "waiting-batch" }), task("r-2", { status: "done" })], steps: [{ at: T, enabled: false }] },
];

async function run(s: Script) {
  const tasks = structuredClone(s.tasks) as unknown as InboxTaskView[];
  const saved = cleanBatchSaved(structuredClone(s.saved));
  let step = s.steps[0]!;
  let calls: unknown[] = [];
  let sends = 0;
  let polls: Step["polls"] = [];
  const provider = (name: string): BatchProvider | undefined => (step.keys?.includes(name) ? {
    provider: name,
    submit: async (items) => {
      calls.push(["submit", name, items]);
      if (step.submitFail) throw new Error(step.submitFail);
      return `${name}-b${++sends}`;
    },
    poll: async (id) => {
      calls.push(["poll", name, id]);
      const next = polls!.shift() ?? ({ state: "running" } as BatchPoll);
      if ("fail" in next) throw new Error(next.fail);
      return next;
    },
    cancel: async (id) => void calls.push(["cancel", name, id]),
  } : undefined);
  const runner = new BatchRunner({
    enabled: () => step.enabled !== false,
    provider,
    tasks: () => tasks,
    saved: () => saved,
    question: (t) => `${t.title}\n\n${t.goal}`,
    leaks: (text) => text.includes("private"),
    finish: async (t, text, model) => {
      calls.push(["finish", t.id, text, model]);
      Object.assign(t, { status: "done" });
    },
    save: async () => void calls.push(["save"]),
    hold: async (decide) => {
      for (const t of tasks) if (step.stolen?.includes(t.id)) t.status = "running";
      decide();
      if (step.holdFail) throw new Error(step.holdFail);
    },
    notify: (...a) => calls.push(["notify", ...a]),
    now: () => step.at,
  });
  const out: unknown[] = [];
  for (const t of s.steps) {
    step = t;
    polls = [...(t.polls ?? [])];
    calls = [];
    const changed = await runner.tick();
    // The made-up id of a send not answered yet is random; it never stays in the state.
    out.push(structuredClone({ changed, calls, tasks: tasks.map((x) => ({ ...x, goal: x.goal.slice(0, 80) })), saved, view: runner.view() }));
  }
  return out;
}

const CONNECTIONS = [
  [], [{ id: "a", type: "anthropic", apiKey: "made-up-1" }], [{ id: "a", type: "anthropic" }], [{ id: "a", type: "anthropic", baseUrl: "https://relay.example.invalid", apiKey: "made-up-2" }],
  [{ id: "a", type: "anthropic", baseUrl: "https://relay.example.invalid", apiKey: "made-up-2" }, { id: "b", type: "anthropic", baseUrl: "https://API.anthropic.com/v1", apiKey: "made-up-3" }],
  [{ id: "gemini", type: "openai", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", apiKey: "made-up-4" }], [{ id: "gemini", type: "openai", apiKey: "made-up-5" }],
  [{ id: "gemini", type: "openai", baseUrl: "https://generativelanguage.googleapis.com.example.invalid", apiKey: "made-up-6" }], [{ id: "gemini", type: "openai", baseUrl: "not a url", apiKey: "made-up-7" }],
  [{ id: "a", type: "anthropic", baseUrl: "https://api.anthropic.com@relay.example.invalid", apiKey: "made-up-8" }],
];

test("batch_runner identity fixture matches TypeScript", async () => {
  const cases: unknown[] = [{ op: "constants", in: null, out: [BATCH_POLL_MS, BATCH_RETRY_MS, BATCH_SEND_GIVE_UP_MS, BATCH_GIVE_UP_MS, BATCH_PRICE_FACTOR, Object.entries(BATCH_MODELS).map(([p, m]) => [p, m.model, m.inUsd, m.outUsd]), RESEARCH_SYSTEM] }];
  for (const v of [undefined, null, 7, {}, { open: [open(), { provider: "x" }, null], batchTokens: -1, batchSavedUsd: 2.5, retryAt: 5, lastError: "e", other: 1 }, { open: {}, batchTokens: "1", retryAt: "5" }])
    cases.push({ op: "clean", in: v ?? null, out: cleanBatchSaved(v) });
  for (const s of SCRIPTS) cases.push({ op: "run", in: s, out: await run(s) });
  for (const list of CONNECTIONS) {
    const lookup = batchProvidersFrom(() => list);
    cases.push({ op: "providers", in: list, out: ["anthropic", "gemini"].map((n) => !!lookup(n)) });
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("batch_runner", cases);
  assert.deepEqual(readGolden("batch_runner").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
