import { test } from "node:test";
import assert from "node:assert/strict";
import type { GatePlanStep, GatePlanUpdate, GateStepResult, GateText } from "@kesher/shared";
import { HeavyGate } from "../heavy-gate.js";
import { CpuPool, type PoolEngine } from "../cpu-pool.js";
import { classifyMessage, LIGHT_TOOLS, lightTools } from "./classify.js";
import { gateModelTurn, gateToolArgs, gateToolSpec, transcript } from "./gate-turn.js";
import { taskBoardTool } from "../task-board-tool.js";
import { buildManifest, estimateVramMb, kindOfModel, preflight, quantFactor, type ManifestEntry } from "./manifest.js";
import { askPlan, planOrder, validatePlan } from "./plan.js";
import { PlanRunner, type PlanRunnerDeps } from "./plan-runner.js";
import { ChatGate, READING_ACK_MIN_SEC, ackLoading, ackReading, planSummary, readingSeconds } from "./chat-gate.js";
import { checkStored } from "./gate-store.js";

const GB = 1024 ** 3;

// ---- classifier ----

test("classify: the small model's route is used when it answers in time", async () => {
  const d = await classifyMessage("what is the capital of France?", { ask: async () => '{"route":"quick"}' });
  assert.equal(d.route, "quick");
  assert.equal(d.fellBack, undefined);
});

test("classify: a timeout, bad JSON, an unknown route or a thrown error all mean big", async () => {
  const slow = await classifyMessage("hi", { ask: () => new Promise(() => undefined), budgetMs: 20 });
  assert.deepEqual([slow.route, slow.fellBack], ["big", "failed"]);
  for (const answer of ["not json", '{"route":"maybe"}', "[]"]) {
    const d = await classifyMessage("hi", { ask: async () => answer });
    assert.deepEqual([d.route, d.fellBack], ["big", "failed"], answer);
  }
  const thrown = await classifyMessage("hi", { ask: async () => Promise.reject(new Error("down")) });
  assert.equal(thrown.route, "big");
});

test("classify: no model, or the PC busy (game mode), goes to big without asking", async () => {
  let asked = 0;
  const ask = async () => (asked++, '{"route":"quick"}');
  assert.deepEqual((await classifyMessage("hi", { ask: undefined })).fellBack, "off");
  const paused = await classifyMessage("hi", { ask, paused: () => true });
  assert.deepEqual([paused.route, paused.fellBack, asked], ["big", "paused", 0]);
});

test("classify: a long message is never quick", async () => {
  const d = await classifyMessage("x ".repeat(300), { ask: async () => '{"route":"quick"}' });
  assert.equal(d.route, "big");
});

test("the quick path's tools are only the light ones", () => {
  const chat = ["write_file", "run_command", "web_search", "generate_image", "get_weather", "open_in_chat", "make_music", "edit_file"];
  assert.deepEqual(lightTools(chat), ["web_search", "get_weather", "open_in_chat"]);
  for (const heavy of ["write_file", "edit_file", "run_command", "generate_image", "generate_video", "make_music"]) assert.ok(!LIGHT_TOOLS.includes(heavy), heavy);
});

// ---- the gate's own turn ----

test("gate turn: a constrained tool call becomes a tool call, an answer becomes text; only the given tools", async () => {
  const schemas: Array<Record<string, unknown>> = [];
  let answer = '{"action":"tool","tool":"web_search","args":{"query":"weather haifa"}}';
  const turn = gateModelTurn(async (_sys, _user, schema) => (schemas.push(schema), answer), () => new Date(0));
  const spec = { name: "web_search", description: "Search the web", inputSchema: { type: "object", properties: { query: { type: "string" } } } };
  const r1 = await turn({ messages: [{ role: "user", content: "weather?" }], tools: [spec] }, new AbortController().signal, () => undefined);
  assert.equal(r1.toolCalls[0]?.name, "web_search");
  assert.deepEqual(r1.toolCalls[0]?.arguments, { query: "weather haifa" });
  assert.deepEqual((schemas[0]!.properties as { tool: { enum: string[] } }).tool.enum, ["web_search"]);
  answer = '{"action":"tool","tool":"write_file","args":{}}';
  const r2 = await turn({ messages: [{ role: "user", content: "x" }], tools: [spec] }, new AbortController().signal, () => undefined);
  assert.equal(r2.toolCalls.length, 0, "a tool outside the list is never called");
  answer = '{"action":"answer","text":"Sunny."}';
  let streamed = "";
  const r3 = await turn({ messages: [{ role: "user", content: "x" }], tools: [] }, new AbortController().signal, (t) => (streamed += t));
  assert.deepEqual([r3.text, streamed], ["Sunny.", "Sunny."]);
});

test("gate turn: the task board is read only for the gate (shown with 'read' only; any call becomes a read)", async () => {
  const board = taskBoardTool({} as never).spec;
  const seen: string[] = [];
  const turn = gateModelTurn(async (sys, _user, _schema) => (seen.push(sys), '{"action":"tool","tool":"task_board","args":{"action":"claim","id":"t3"}}'), () => new Date(0));
  const r = await turn({ messages: [{ role: "user", content: "take t3" }], tools: [board] }, new AbortController().signal, () => undefined);
  assert.deepEqual(r.toolCalls[0]?.arguments, { action: "read" }, "a claim the model asked for runs as a read");
  assert.doesNotMatch(seen[0]!, /claim|done|block|add/, "the prompt lists no writing action");
  assert.deepEqual((gateToolSpec(board).inputSchema.properties as { action: { enum: string[] } }).action.enum, ["read"]);
  for (const action of ["claim", "release", "done", "block", "note", "add"]) assert.deepEqual(gateToolArgs("task_board", { action, id: "t1", text: "x" }), { action: "read" });
  assert.deepEqual(gateToolArgs("web_search", { query: "q" }), { query: "q" }, "other light tools keep their arguments");
});

test("gate turn: the transcript has no system turn and shows tool results", () => {
  const t = transcript([{ role: "user", content: "q" }, { role: "assistant", content: "", toolCalls: [{ id: "1", name: "web_search", arguments: { query: "a" } }] }, { role: "tool", toolCallId: "1", toolName: "web_search", content: "found" }]);
  assert.match(t, /User: q/);
  assert.match(t, /You called web_search/);
  assert.match(t, /Result of web_search: found/);
});

// ---- manifest and preflight ----

test("manifest: VRAM estimate = file × quant factor + KV for the context + runtime; kinds from names", () => {
  assert.equal(quantFactor("Qwen3-8B-Q4_K_M.gguf"), 1.08);
  assert.equal(quantFactor("model-Q8_0.gguf"), 1.05);
  assert.equal(quantFactor("model-F16.gguf"), 1.03);
  // 5 GiB Q4 at 16K: 5120 × 1.08 + 128 × 16.384 + 300.
  assert.equal(estimateVramMb(5 * GB, "x-Q4_K_M.gguf", 16_384), Math.round(5120 * 1.08 + 128 * 16.384 + 300));
  assert.equal(kindOfModel("Qwen3-Coder-30B"), "code");
  assert.equal(kindOfModel("Qwen2.5-VL-7B"), "vision");
  assert.equal(kindOfModel("Qwen3.8-14B"), "chat");
  const m = buildManifest([{ name: "Qwen3-14B", path: "/m/q.gguf", sizeBytes: 9 * GB, loadSec: 33 }], ["generate_image", "web_search"], 8192);
  assert.deepEqual(m.map((e) => [e.name, e.kind, e.measured]), [["Qwen3-14B", "chat", true], ["image", "image", false]]);
});

test("preflight refuses a load that does not fit, allows one that fits after unloading our own models", () => {
  assert.equal(preflight({ vramMb: 8000 }, 4000).ok, false);
  const after = preflight({ vramMb: 8000 }, 4000, 6000);
  assert.deepEqual([after.ok, after.unloadFirst], [true, true]);
  assert.equal(preflight({ vramMb: 8000 }, undefined).ok, true, "no reading: the load goes");
});

// ---- plan ----

const MODELS: ManifestEntry[] = [
  { name: "qwen", kind: "chat", vramMb: 9000, loadSec: 30, measured: true, path: "/m/qwen.gguf" },
  { name: "coder", kind: "code", vramMb: 12_000, loadSec: 40, measured: false, path: "/m/coder.gguf" },
  { name: "image", kind: "image", vramMb: 9000, loadSec: 20, measured: false, tool: "generate_image" },
  { name: "music", kind: "music", vramMb: 7000, loadSec: 25, measured: false, tool: "make_music" },
];
const step = (id: string, kind: string, model: string, dependsOn: string[] = []) => ({ id, kind, model, input: `make ${id}`, dependsOn, estSec: 10 });

test("plan validation: cycles, unknown models, wrong kinds and unknown dependencies are refused", () => {
  assert.equal(validatePlan({ steps: [step("a", "image", "image", ["b"]), step("b", "music", "music", ["a"])] }, MODELS).ok, false);
  const unknown = validatePlan({ steps: [step("a", "image", "flux-9000")] }, MODELS);
  assert.ok(!unknown.ok && /unknown model/.test(unknown.error));
  assert.equal(validatePlan({ steps: [step("a", "image", "qwen")] }, MODELS).ok, false, "a chat model does not draw");
  assert.equal(validatePlan({ steps: [step("a", "image", "image", ["zz"])] }, MODELS).ok, false);
  assert.equal(validatePlan({ steps: [step("a", "image", "image", ["a"])] }, MODELS).ok, false);
  assert.equal(validatePlan({ steps: [] }, MODELS).ok, false);
  const ok = validatePlan({ steps: [step("a", "code", "coder"), step("b", "chat", "coder", ["a"])] }, MODELS);
  assert.ok(ok.ok);
});

test("plan order: every step after the steps it needs, else as written", () => {
  const order = planOrder([step("video", "image", "image", ["img", "song"]), step("img", "image", "image"), step("song", "music", "music", ["img"])] as GatePlanStep[]);
  assert.deepEqual(order?.map((s) => s.id), ["img", "song", "video"]);
});

test("askPlan: the model's JSON plan is checked; a bad answer gives no plan", async () => {
  const good = await askPlan(async () => JSON.stringify({ steps: [step("s1", "image", "image"), step("s2", "music", "music", ["s1"])] }), "thumbnail and a song", MODELS);
  assert.ok(good.ok && good.plan.steps.length === 2);
  assert.equal((await askPlan(async () => "nope", "x", MODELS)).ok, false);
  assert.equal((await askPlan(() => new Promise(() => undefined), "x", MODELS, undefined, 20)).ok, false);
});

// ---- runner ----

interface Harness {
  deps: PlanRunnerDeps;
  events: GatePlanUpdate[];
  calls: string[];
}

/** A runner's PC side made of fakes: every call is logged in `calls`. */
function harness(over: Partial<PlanRunnerDeps> = {}, models = MODELS): Harness {
  const events: GatePlanUpdate[] = [];
  const calls: string[] = [];
  const copy = models.map((m) => ({ ...m }));
  const deps: PlanRunnerDeps = {
    gate: new HeavyGate(),
    model: (name) => copy.find((m) => m.name === name),
    load: async (e) => void calls.push(`load ${e.name}`),
    unload: async (e) => void calls.push(`unload ${e.name}`),
    run: async (s, inputs) => (calls.push(`run ${s.id}${Object.keys(inputs).length ? ` <${Object.keys(inputs).join(",")}` : ""}`), { ref: `a.${s.id}` }),
    busy: async () => undefined,
    freeVramMb: async () => 24_000,
    emit: (u) => void events.push(u),
    sleep: async () => undefined,
    ...over,
  };
  return { deps, events, calls };
}

const plan = (...steps: ReturnType<typeof step>[]) => {
  const r = validatePlan({ steps }, MODELS);
  if (!r.ok) throw new Error(r.error);
  return r.plan;
};

test("runner: steps run in dependency order through the heavy gate; media unloads after its step, the chat model stays", async () => {
  const h = harness();
  const r = new PlanRunner(plan(step("song", "music", "music", ["img"]), step("img", "image", "image"), step("text", "chat", "qwen", ["song"])), h.deps);
  assert.equal(await r.start(), "done");
  assert.deepEqual(h.calls, ["load image", "run img", "unload image", "load music", "run song <img", "unload music", "load qwen", "run text <song"]);
  const done = h.events.at(-1);
  assert.ok(done?.phase === "done" && Object.keys(done.results).length === 3);
  assert.deepEqual(h.events.map((e) => e.phase).slice(0, 4), ["start", "loading", "running", "stepDone"]);
});

test("runner: a failed step frees memory, is retried once, then the plan stops with the finished steps kept", async () => {
  let tries = 0;
  const h = harness({
    run: async (s) => {
      if (s.id === "song") {
        tries++;
        throw new Error("out of memory");
      }
      return { ref: `a.${s.id}` };
    },
  });
  const r = new PlanRunner(plan(step("img", "image", "image"), step("song", "music", "music"), step("vid", "image", "image", ["song"])), h.deps);
  assert.equal(await r.start(), "stopped");
  assert.equal(tries, 2, "one retry");
  const failed = h.events.filter((e): e is Extract<GatePlanUpdate, { phase: "failed" }> => e.phase === "failed");
  assert.deepEqual(failed.map((f) => f.willRetry), [true, false]);
  assert.ok(h.calls.filter((c) => c === "unload music").length >= 2, "memory freed after each failure");
  const done = h.events.at(-1) as Extract<GatePlanUpdate, { phase: "done" }>;
  assert.deepEqual(Object.keys(done.results), ["img"]);
  assert.equal(r.states().vid, "pending", "the step after the failure did not run");
});

test("runner: a step that succeeds on the retry goes on", async () => {
  let tries = 0;
  const h = harness({ run: async (s) => (s.id === "a" && tries++ === 0 ? Promise.reject(new Error("flaky")) : { ref: s.id }) });
  assert.equal(await new PlanRunner(plan(step("a", "image", "image"), step("b", "music", "music")), h.deps).start(), "done");
});

test("runner: skip drops a waiting step and the steps that need it; cancel stops the plan with results kept", async () => {
  const h = harness();
  const r = new PlanRunner(plan(step("a", "image", "image"), step("b", "music", "music"), step("c", "image", "image", ["b"])), h.deps);
  assert.equal(r.skip("b"), true);
  assert.equal(await r.start(), "done");
  const skipped = h.events.filter((e): e is Extract<GatePlanUpdate, { phase: "skipped" }> => e.phase === "skipped");
  assert.deepEqual(skipped.map((s) => [s.stepId, s.why]), [["b", "user"], ["c", "dependency"]]);
  assert.equal(r.skip("a"), false, "a finished step cannot be skipped");

  let release!: () => void;
  const box: { r?: PlanRunner } = {};
  const h2 = harness({
    run: (s, _i, signal) =>
      s.id === "a"
        ? Promise.resolve({ ref: "a.a" })
        : new Promise<GateStepResult>((_res, rej) => {
            release = () => rej(new Error("aborted"));
            signal.addEventListener("abort", () => release(), { once: true });
            setTimeout(() => box.r!.cancel(), 0);
          }),
  });
  box.r = new PlanRunner(plan(step("a", "image", "image"), step("b", "music", "music")), h2.deps);
  assert.equal(await box.r.start(), "cancelled");
  const done = h2.events.at(-1) as Extract<GatePlanUpdate, { phase: "done" }>;
  assert.deepEqual([done.status, Object.keys(done.results)], ["cancelled", ["a"]]);
});

test("runner: a step skipped while it waits for room, or while room is made, does not run", async () => {
  const box: { r?: PlanRunner } = {};
  let busy = true;
  const h = harness({
    busy: async () => (busy ? { en: "A game is running", he: "משחק פתוח" } : undefined),
    sleep: async () => {
      box.r!.skip("a");
      busy = false;
    },
  });
  box.r = new PlanRunner(plan(step("a", "image", "image"), step("b", "music", "music")), h.deps);
  assert.equal(await box.r.start(), "done");
  assert.deepEqual(box.r.states(), { a: "skipped", b: "done" });
  assert.deepEqual(h.events.filter((e) => "stepId" in e && e.stepId === "a").map((e) => e.phase), ["paused", "skipped"]);

  // The skip lands during the last read before the step starts.
  let reads = 0;
  const h2 = harness({
    freeVramMb: async () => {
      if (reads++ === 0) box.r!.skip("a");
      return 100_000;
    },
  });
  box.r = new PlanRunner(plan(step("a", "image", "image")), h2.deps);
  assert.equal(await box.r.start(), "done");
  assert.deepEqual(box.r.states(), { a: "skipped" });
  assert.equal(h2.events.some((e) => e.phase === "running"), false);
});

test("runner: skipping the running step aborts only it", async () => {
  const box: { r?: PlanRunner } = {};
  const h = harness({
    run: (s, _i, signal) =>
      s.id === "a"
        ? new Promise<GateStepResult>((_res, rej) => {
            signal.addEventListener("abort", () => rej(new Error("aborted")), { once: true });
            setTimeout(() => box.r!.skip("a"), 0);
          })
        : Promise.resolve({ ref: s.id }),
  });
  box.r = new PlanRunner(plan(step("a", "image", "image"), step("b", "music", "music")), h.deps);
  assert.equal(await box.r.start(), "done");
  assert.deepEqual(box.r.states(), { a: "skipped", b: "done" });
});

test("runner: preflight pauses the plan when the graphics memory is short even after unloading ours; the hook may stop it", async () => {
  const reasons: GateText[] = [];
  const h = harness({ freeVramMb: async () => 2000, ownVramMb: async () => 1000, onBusy: async (_s, why) => (reasons.push(why), "stop") });
  const r = new PlanRunner(plan(step("a", "image", "image")), h.deps);
  assert.equal(await r.start(), "stopped");
  assert.ok(!h.calls.some((c) => c.startsWith("load")), "nothing was loaded");
  assert.match(reasons[0]!.en, /Not enough graphics memory for image/);
  assert.ok(h.events.some((e) => e.phase === "paused"));
});

test("runner: room after unloading our own models → they are unloaded first, then the step runs", async () => {
  let freed = 0;
  const h = harness({ freeVramMb: async () => 4000, ownVramMb: async () => 9000, freeOwn: async () => void freed++ });
  assert.equal(await new PlanRunner(plan(step("a", "image", "image")), h.deps).start(), "done");
  assert.equal(freed, 1);
});

test("runner: a game pauses the plan with the reason; it goes on when the game ends", async () => {
  let checks = 0;
  const h = harness({ busy: async () => (checks++ < 2 ? { he: "משחק פועל", en: "a game is running" } : undefined) });
  assert.equal(await new PlanRunner(plan(step("a", "image", "image")), h.deps).start(), "done");
  const paused = h.events.filter((e) => e.phase === "paused");
  assert.equal(paused.length, 1, "the same reason is said once");
  assert.ok(h.calls.includes("run a"));
});

// ---- the gate ----

test("gate: off by default does nothing; plan turns the prompt into a summary answer and runs the steps", async () => {
  const settings = { on: false, model: "", threads: 0, translate: false };
  const answers: Record<string, string> = { route: '{"route":"plan"}', plan: JSON.stringify({ steps: [step("s1", "image", "image")] }) };
  const ask = async (system: string) => (/route one chat message/.test(system) ? answers.route! : answers.plan!);
  const pc = { gate: new HeavyGate(), busy: async () => undefined, freeVramMb: async () => 24_000, unloadMedia: async () => undefined, unloadMain: async () => undefined };
  const g = new ChatGate({ settings: () => settings, ask: () => (settings.on ? ask : undefined), modelId: () => "llamacpp-cpu/gate", paused: () => false, pc, planStartDelayMs: 0 });
  assert.equal(g.on(), false);
  settings.on = true;
  assert.equal((await g.decide("make a thumbnail and a song")).route, "plan");
  const updates: GatePlanUpdate[] = [];
  const finished = new Promise<void>((resolve) => {
    void g
      .plan("make a thumbnail", {
        chatId: "c1",
        manifest: async () => MODELS,
        loadModel: async () => undefined,
        runStep: async (s) => ({ ref: `a.${s.id}` }),
        emit: (_id, u) => {
          updates.push(u);
          if (u.phase === "done") resolve();
        },
      })
      .then(async (t) => {
        assert.ok(t);
        assert.deepEqual(t.tools, []);
        const r = await t.model({ messages: [], tools: [] }, new AbortController().signal, () => undefined);
        assert.match(r.text, /The plan \(1 steps/);
      });
  });
  await finished;
  assert.deepEqual(updates.map((u) => u.phase), ["start", "loading", "running", "stepDone", "done"]);
});

test("gate: the quick turn gets only the light tools; the translator only for Hebrew with gate.translate on", () => {
  const settings = { on: true, model: "", threads: 0, translate: false };
  const pc = { gate: new HeavyGate(), busy: async () => undefined, freeVramMb: async () => undefined, unloadMedia: async () => undefined, unloadMain: async () => undefined };
  const g = new ChatGate({ settings: () => settings, ask: () => async () => "{}", modelId: () => "g", paused: () => false, pc, translate: async (s) => s });
  assert.deepEqual(g.quickTurn(["write_file", "web_search", "run_command", "web_fetch"])?.tools, ["web_search", "web_fetch"]);
  assert.equal(g.translatorFor("שלום"), undefined, "off until measured");
  settings.translate = true;
  assert.ok(g.translatorFor("מה השעה?"));
  assert.equal(g.translatorFor("what time is it?"), undefined);
  assert.match(ackLoading("Qwen3.8", 40).en, /loading Qwen3\.8 \(~40 s\)/);
  assert.match(planSummary(plan(step("a", "image", "image")), true), /התוכנית/);
});

test("gate role in the CPU pool: interactive like chat, waits in the full game mode, keeps its thread cap", async () => {
  const loads: Array<[string, number]> = [];
  const engine: PoolEngine = { load: async (role, _s, threads) => void loads.push([role, threads]), unload: async () => undefined };
  const pool = new CpuPool({ engine, spec: (role) => ({ file: `/m/${role}.gguf`, ramMb: 1000, ...(role === "gate" ? { threads: 2 } : {}) }), settings: () => ({ maxGenerating: 1, ramBudgetMb: 8000, idleMinutes: { gate: 0, chat: 0, watchdog: 0, translator: 0, embeddings: 0 } }), cores: 16, setTimer: () => 0, clearTimer: () => undefined });
  pool.setPlaying(true);
  assert.equal(await pool.run("gate", async () => "ok"), "ok", "a game (not the full game mode) does not hold the gate");
  assert.deepEqual(loads[0], ["gate", 2]);
  await pool.setStopped(true);
  let ran = false;
  const job = pool.run("gate", async () => void (ran = true));
  // flake-scan-ok: absence, nothing to poll for
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(ran, false, "the full game mode holds it");
  await pool.setStopped(false);
  await job;
  assert.equal(ran, true);
});

test("the reading line says the wait is the prompt's reading, with its size and time", () => {
  // The PC's first turn: 18.4K tokens at ~495 tokens a second.
  const sec = readingSeconds(18_414, 495)!;
  assert.equal(sec, 37);
  assert.ok(sec >= READING_ACK_MIN_SEC);
  assert.deepEqual(ackReading(18_414, sec), { he: "קורא את ההודעה ואת השיחה (כ-18K טוקנים, כ-37 שנ׳)", en: "Reading the message and the chat (~18K tokens, ~37 s)" });
  assert.equal(readingSeconds(18_414, undefined), undefined, "no speed measured yet: no guess");
});

test("a saved plan is checked like a new one: kinds, step count, ids, dependencies, no circle", () => {
  const s = (id: string, dependsOn: string[] = [], kind = "image") => ({ id, kind, model: "image", input: "x", dependsOn, estSec: 1 });
  const stored = (...steps: unknown[]) => ({ planId: "p", chatId: "c", plan: { steps }, snapshot: { states: {}, stepId: "a", afterFree: true } });
  assert.ok(checkStored(stored(s("a"), s("b", ["a"]))));
  for (const steps of [[s("a", [], "shell")], Array.from({ length: 9 }, (_, i) => s(i ? `s${i}` : "a")), [s("a"), s("a")], [s("a", ["b"]), s("b", ["a"])], [s("a", ["nothing"])], [{ ...s("a"), dependsOn: [1] }]]) {
    assert.equal(checkStored(stored(...steps)), undefined, JSON.stringify(steps));
  }
});
