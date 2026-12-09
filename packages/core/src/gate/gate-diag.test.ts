/**
 * Why the gate did not answer two quick Hebrew questions on the PC (29.11): the reason of every fallback is told
 * apart and kept (GET /api/gate `recent`), a model that is not loaded yet is warmed instead of eating the sort's
 * budget, and a loaded small model answers "17 × 23" through the quick path.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { HeavyGate } from "../heavy-gate.js";
import { CpuPool, type PoolEngine } from "../cpu-pool.js";
import type { AskJson } from "../tool-router.js";
import { classifyMessage, CLASSIFY_BUDGET_MS } from "./classify.js";
import { ChatGate, RECENT_DECISIONS, type GateModelState } from "./chat-gate.js";
import { waitFor } from "../test-util.js";

const pc = { gate: new HeavyGate(), busy: async () => undefined, freeVramMb: async () => 24_000, unloadMedia: async () => undefined, unloadMain: async () => undefined };

/** A gate on a fake small model: `route` sorts, `answer` is its quick answer. */
function gateWith(o: { state?: () => GateModelState; ask?: AskJson; warm?: () => Promise<void> }) {
  const lines: string[] = [];
  const ask: AskJson = o.ask ?? (async (system) => (/route one chat message/.test(system) ? '{"route":"quick"}' : '{"action":"answer","text":"391"}'));
  const g = new ChatGate({
    settings: () => ({ on: true, model: "", threads: 0, translate: false }),
    ask: () => ask,
    modelId: () => "llamacpp-cpu/gate",
    paused: () => false,
    pc,
    ...(o.state ? { modelState: o.state } : {}),
    ...(o.warm ? { warm: o.warm } : {}),
    log: (l) => lines.push(l),
  });
  return { g, lines };
}

test("classify: the budget fits a 2B on three threads, and a failure says why (timeout, parse, error)", async () => {
  assert.ok(CLASSIFY_BUDGET_MS >= 3000);
  const slow = await classifyMessage("hi", { ask: () => new Promise(() => undefined), budgetMs: 20 });
  assert.deepEqual([slow.route, slow.fellBack, slow.why], ["big", "failed", "timeout"]);
  const parse = await classifyMessage("hi", { ask: async () => "not json" });
  assert.deepEqual([parse.fellBack, parse.why], ["failed", "parse"]);
  const error = await classifyMessage("hi", { ask: async () => Promise.reject(new Error("down")) });
  assert.deepEqual([error.fellBack, error.why], ["failed", "error"]);
});

test("gate: a model not loaded yet → big at once (no wait) and the load starts; once loaded, '17 × 23' goes the quick path", async () => {
  let state: GateModelState = "unloaded";
  let warmed = 0;
  let asked = 0;
  const ask: AskJson = async (system) => {
    asked++;
    return /route one chat message/.test(system) ? '{"route":"quick"}' : '{"action":"answer","text":"17 × 23 = 391"}';
  };
  const { g, lines } = gateWith({ state: () => state, ask, warm: async () => void warmed++ });
  const first = await g.decide("כמה זה 17 כפול 23?");
  assert.deepEqual([first.route, first.fellBack], ["big", "unloaded"]);
  assert.equal(asked, 0, "the cold model is not asked inside the budget");
  assert.equal(warmed, 1);
  state = "ready";
  const second = await g.decide("כמה זה 17 כפול 23?");
  assert.equal(second.route, "quick");
  const turn = g.quickTurn(["web_search", "write_file"])!;
  let shown = "";
  const r = await turn.model({ messages: [{ role: "user", content: "כמה זה 17 כפול 23?" }], tools: [] }, new AbortController().signal, (t) => void (shown += t));
  assert.equal(r.text, "17 × 23 = 391");
  assert.equal(shown, r.text);
  const recent = g.recent();
  assert.deepEqual(recent.map((x) => [x.route, x.reason, x.answer]), [["big", "unloaded", undefined], ["quick", undefined, "answered"]]);
  // Never the message itself: its length only, in the record and in the log.
  assert.equal(recent[0]!.chars, "כמה זה 17 כפול 23?".length);
  assert.ok(!JSON.stringify(recent).includes("17 כפול") && !lines.join("\n").includes("17 כפול"));
  assert.match(lines[0]!, /^gate: big \(unloaded\) in 0 ms, \d+ chars$/);
});

test("gate: a model busy with another job → big without waiting; a failed quick answer is recorded", async () => {
  const busy = gateWith({ state: () => "busy" });
  assert.deepEqual([(await busy.g.decide("hi")).fellBack], ["busy"]);
  // A quick answer that fails hands the message to the big model; the record and the log say so.
  const failing = gateWith({ ask: async (system) => (/route one chat message/.test(system) ? '{"route":"quick"}' : Promise.reject(new Error("engine down"))) });
  await failing.g.decide("what time is it?");
  const turn = failing.g.quickTurn([])!;
  await assert.rejects(turn.model({ messages: [{ role: "user", content: "what time is it?" }], tools: [] }, new AbortController().signal, () => undefined));
  assert.equal(failing.g.recent().at(-1)!.answer, "failed");
  assert.ok(failing.lines.some((l) => /quick answer failed/.test(l)));
});

test("gate: the recent list keeps the last 20, and the chat's skips (code chat, picture) are recorded too", async () => {
  const { g } = gateWith({ state: () => "ready" });
  g.note("big", 5, "code chat");
  for (let i = 0; i < RECENT_DECISIONS + 3; i++) await g.decide(`q${i}`);
  const recent = g.recent();
  assert.equal(recent.length, RECENT_DECISIONS);
  assert.ok(!recent.some((r) => r.reason === "code chat"), "the oldest went first");
  assert.equal(recent.at(-1)!.chars, `q${RECENT_DECISIONS + 2}`.length);
});

test("CPU pool: modelState tells unloaded / ready / busy, and warm loads a role once without a job", async () => {
  const loads: string[] = [];
  let release!: () => void;
  const engine: PoolEngine = { load: async (role) => void loads.push(role), unload: async () => undefined };
  const pool = new CpuPool({ engine, spec: (role) => ({ file: `/m/${role}.gguf`, ramMb: 1000 }), settings: () => ({ maxGenerating: 2, ramBudgetMb: 8000, idleMinutes: { gate: 0, chat: 0, watchdog: 0, translator: 0, embeddings: 0 } }), cores: 16, setTimer: () => 0, clearTimer: () => undefined });
  assert.equal(pool.modelState("chat"), "unloaded");
  await pool.warm("chat");
  await pool.warm("chat");
  assert.deepEqual(loads, ["chat"]);
  assert.equal(pool.modelState("chat"), "ready");
  const job = pool.run("chat", () => new Promise<void>((r) => (release = r)));
  await waitFor(async () => pool.modelState("chat") === "busy");
  assert.equal(pool.modelState("chat"), "busy");
  release();
  await job;
  assert.equal(pool.modelState("chat"), "ready");
});
