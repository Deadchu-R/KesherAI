import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentEvent, GatePlanStep } from "@kesher/shared";
import { ackShows, activeStep, bigAsked, bilingualError, canReorder, foldAcks, foldPlans, gateHidden, gateInputs, gateModelChoices, loadFraction, moveStep, orderProblem, planCounts, suggestScheduleAt, translatedParts } from "./gate-view";

const line = { he: "שורה", en: "line" };
let seq = 0;
/** One event with the next seq (the type is checked by the caller's literal). */
const ev = (e: Record<string, unknown>, at = "2026-11-29T12:00:00Z"): AgentEvent => ({ seq: ++seq, at, ...e }) as unknown as AgentEvent;
const steps: GatePlanStep[] = [
  { id: "s1", kind: "image", model: "FLUX.2 Klein", input: "a thumbnail", dependsOn: [], estSec: 40 },
  { id: "s2", kind: "music", model: "ACE-Step", input: "a song", dependsOn: [], estSec: 90 },
  { id: "s3", kind: "video", model: "Wan 2.2", input: "a video", dependsOn: ["s1", "s2"], estSec: 300 },
];
const plan = (e: Record<string, unknown>, at?: string) => ev({ type: "gate_plan", planId: "p1", line, ...e }, at);

test("acks: a later event with the same id replaces the line, drawn where the first one was; another id is its own line", () => {
  seq = 0;
  const events = [
    ev({ type: "user", text: "fix it" }),
    ev({ type: "gate_ack", id: "a1", line, state: "loading", model: "Qwen3.8", loadSec: 40 }),
    ev({ type: "gate_ack", id: "a1", line, state: "loading", model: "Qwen3.8", loadSec: 40, elapsedSec: 12 }),
    ev({ type: "gate_ack", id: "a2", line, state: "planning" }),
    ev({ type: "gate_ack", id: "a1", line, state: "ready", model: "Qwen3.8", loadSec: 40, elapsedSec: 38 }),
  ];
  const acks = foldAcks(events);
  assert.equal(acks.size, 2);
  assert.deepEqual([acks.get("a1")!.firstSeq, acks.get("a1")!.ev.state, acks.get("a1")!.ev.elapsedSec], [2, "ready", 38]);
  assert.deepEqual([...gateHidden(events)].sort(), [3, 5], "only the first event of each ack is drawn");
});

test("acks: the line goes once the answer starts (streaming for the newest, or an answer after it)", () => {
  seq = 0;
  const events = [ev({ type: "user", text: "x" }), ev({ type: "gate_ack", id: "a1", line, state: "loading" })];
  const a = foldAcks(events).get("a1")!;
  assert.equal(ackShows(a, events, false, true), true);
  assert.equal(ackShows(a, events, true, true), false, "writing now");
  assert.equal(ackShows(a, events, true, false), true, "an older ack is not the one being answered");
  assert.equal(ackShows(a, [...events, ev({ type: "assistant", turn: 1, text: "done" })], false, true), false);
});

test("plan: steps in order; loading, running n/N and each result as it lands", () => {
  seq = 0;
  const v = foldPlans([
    plan({ phase: "start", steps }),
    plan({ phase: "loading", stepId: "s1", model: "FLUX.2 Klein", loadSec: 14 }, "2026-11-29T12:00:05Z"),
    plan({ phase: "running", stepId: "s1", step: 1, total: 3 }),
    plan({ phase: "stepDone", stepId: "s1", result: { ref: "a.thumb1", text: "made" } }),
    plan({ phase: "loading", stepId: "s2", model: "ACE-Step", loadSec: 20 }),
  ]).get("p1")!;
  assert.equal(v.firstSeq, 1);
  assert.deepEqual(v.steps.map((s) => s.step.id), ["s1", "s2", "s3"]);
  assert.deepEqual(v.steps.map((s) => s.state), ["done", "loading", "waiting"]);
  assert.equal(v.steps[0]!.result?.ref, "a.thumb1");
  assert.equal(v.steps[0]!.n, 1);
  assert.equal(v.steps[1]!.loadSec, 20);
  assert.equal(activeStep(v)?.step.id, "s2");
});

test("plan: a failure that will be retried stays going with its note; a second one fails the step", () => {
  seq = 0;
  const events = [plan({ phase: "start", steps }), plan({ phase: "running", stepId: "s1", step: 1, total: 3 }), plan({ phase: "failed", stepId: "s1", error: "out of memory", willRetry: true })];
  let s1 = foldPlans(events).get("p1")!.steps[0]!;
  assert.deepEqual([s1.state, s1.willRetry, s1.error], ["loading", true, "out of memory"]);
  events.push(plan({ phase: "running", stepId: "s1", step: 1, total: 3 }), plan({ phase: "stepDone", stepId: "s1", result: { ref: "a.x" } }));
  s1 = foldPlans(events).get("p1")!.steps[0]!;
  assert.deepEqual([s1.state, s1.error], ["done", undefined], "a retry that works clears the note");
  events.push(plan({ phase: "failed", stepId: "s2", error: "boom", willRetry: false }));
  assert.equal(foldPlans(events).get("p1")!.steps[1]!.state, "failed");
});

test("plan: skip by the user and by dependency; pause shows the reason until the plan goes on", () => {
  seq = 0;
  const events = [plan({ phase: "start", steps }), plan({ phase: "skipped", stepId: "s2", why: "user" }), plan({ phase: "skipped", stepId: "s3", why: "dependency" }), plan({ phase: "paused", stepId: "s1", reason: { he: "משחק רץ", en: "A game runs" } })];
  let v = foldPlans(events).get("p1")!;
  assert.deepEqual(v.steps.map((s) => [s.state, s.why]), [["paused", undefined], ["skipped", "user"], ["skipped", "dependency"]]);
  assert.deepEqual([v.status, v.paused?.en], ["paused", "A game runs"]);
  events.push(plan({ phase: "loading", stepId: "s1", model: "FLUX.2 Klein" }));
  v = foldPlans(events).get("p1")!;
  assert.deepEqual([v.status, v.paused, v.steps[0]!.state], ["running", undefined, "loading"]);
});

test("plan: done collapses to counts; results fill in, open steps count as skipped", () => {
  seq = 0;
  const events = [plan({ phase: "start", steps }), plan({ phase: "stepDone", stepId: "s1", result: { ref: "a.1" } }), plan({ phase: "failed", stepId: "s2", error: "x", willRetry: false }), plan({ phase: "done", status: "stopped", results: { s1: { ref: "a.1" } } })];
  const v = foldPlans(events).get("p1")!;
  assert.equal(v.status, "stopped");
  assert.deepEqual(planCounts(v), { done: 1, failed: 1, skipped: 1, total: 3 });
  assert.deepEqual([...gateHidden(events)].sort((a, b) => a - b), [2, 3, 4], "the card sits at the plan's first event");
});

test("answer with the big model: the re-sent question is hidden; the quick answer goes only once the big one lands", () => {
  seq = 0;
  const events = [ev({ type: "user", text: "weather?" }), ev({ type: "assistant", turn: 1, text: "Sunny.", by: "gate" }), ev({ type: "user", text: "weather?", bigFor: 2 })];
  assert.deepEqual([...gateHidden(events)], [3], "no duplicate question; the quick answer stays while the big model works");
  assert.deepEqual([...bigAsked(events)], [2]);
  events.push(ev({ type: "assistant", turn: 2, text: "Sunny, 24°C, light wind." }));
  assert.deepEqual([...gateHidden(events)].sort(), [2, 3], "the big answer replaces the quick one");
});

test("load bar: elapsed over the load time, capped below full; none without a load time", () => {
  assert.equal(loadFraction(10, 40), 0.25);
  assert.equal(loadFraction(80, 40), 0.95);
  assert.equal(loadFraction(5, undefined), undefined);
  assert.equal(loadFraction(5, 0), undefined);
});

test("translation: each translated paragraph keeps its own original; a mismatch is one part; streaming pairs what came", () => {
  const he = "פסקה ראשונה. עוד משפט.\n\nפסקה שנייה.";
  const en = "First paragraph. Another sentence.\n\nSecond paragraph.";
  assert.deepEqual(translatedParts(he, en), [
    { text: "פסקה ראשונה. עוד משפט.", original: "First paragraph. Another sentence." },
    { text: "פסקה שנייה.", original: "Second paragraph." },
  ]);
  assert.deepEqual(translatedParts("הכול יחד.", en), [{ text: "הכול יחד.", original: en }], "paragraphs that do not line up: one part, one toggle");
  assert.deepEqual(translatedParts("פסקה ראשונה.", en, true), [{ text: "פסקה ראשונה.", original: "First paragraph. Another sentence." }], "the original runs ahead while streaming");
  assert.deepEqual(translatedParts("", en), []);
});

test("fast model choices: small GGUF file names only, no projectors or duplicates, smallest first", () => {
  const G = 1024 ** 3;
  assert.deepEqual(gateModelChoices([
    { name: "Qwen3.5-4B-Q4_K_M.gguf", size: 2.6 * G, gguf: true },
    { name: "sub/Qwen3.5-2B-Q4_K_M.gguf", size: 1.3 * G, gguf: true },
    { name: "Qwen3.5-2B-Q4_K_M.gguf", size: 1.3 * G, gguf: true },
    { name: "mmproj-Qwen3.5-4B.gguf", size: 0.6 * G, gguf: true },
    { name: "Qwen3.6-27B-Q4_K_M.gguf", size: 16 * G, gguf: true },
    { name: "flux.safetensors", size: 1 * G, gguf: false },
  ]), [{ file: "Qwen3.5-2B-Q4_K_M.gguf", gb: 1.3 }, { file: "Qwen3.5-4B-Q4_K_M.gguf", gb: 2.6 }]);
});

test("busy choices: paused carries them; a smaller model updates its step; going on clears them", () => {
  seq = 0;
  const choices = { mode: "hold", smallerWhy: { he: "אין", en: "No smaller image model" }, since: 1 };
  const events = [plan({ phase: "start", steps }), plan({ phase: "paused", stepId: "s1", reason: { he: "משחק", en: "a game" }, choices })];
  let v = foldPlans(events).get("p1")!;
  assert.deepEqual([v.status, v.choices?.mode, v.choices?.smallerWhy?.en], ["paused", "hold", "No smaller image model"]);
  events.push(plan({ phase: "model", stepId: "s1", model: "FLUX small", estSec: 25 }), plan({ phase: "loading", stepId: "s1", model: "FLUX small", loadSec: 10 }));
  v = foldPlans(events).get("p1")!;
  assert.deepEqual([v.steps[0]!.step.model, v.steps[0]!.step.estSec, v.status, v.choices], ["FLUX small", 25, "running", undefined]);
});

test("reorder: the card follows `reordered`; allowed only before a step began; moves and dependency problems", () => {
  seq = 0;
  const events = [plan({ phase: "start", steps }), plan({ phase: "reordered", order: ["s2", "s1", "s3"] })];
  let v = foldPlans(events).get("p1")!;
  assert.deepEqual(v.steps.map((s) => s.step.id), ["s2", "s1", "s3"]);
  assert.equal(canReorder(v), true);
  events.push(plan({ phase: "loading", stepId: "s2", model: "ACE-Step" }));
  v = foldPlans(events).get("p1")!;
  assert.equal(canReorder(v), false, "a step began");
  assert.deepEqual(moveStep(["a", "b", "c"], 2, 0), ["c", "a", "b"]);
  assert.deepEqual(moveStep(["a", "b", "c"], 0, -1), ["a", "b", "c"], "clamped: nothing moves");
  assert.deepEqual(orderProblem(steps, ["s3", "s1", "s2"])?.needs.id, "s1");
  assert.equal(orderProblem(steps, ["s2", "s1", "s3"]), undefined);
});

test("reload line and what the model got: folded from their events; gate_input is hidden as its own row", () => {
  seq = 0;
  const events = [
    ev({ type: "user", text: "תקן את src/a.ts" }),
    ev({ type: "gate_input", text: "Fix src/a.ts" }),
    plan({ phase: "start", steps }),
    plan({ phase: "reload", model: "Qwen3.8", state: "loading", loadSec: 30 }),
    plan({ phase: "reload", model: "Qwen3.8", state: "ready" }),
  ];
  assert.deepEqual([...gateInputs(events)], [[1, "Fix src/a.ts"]]);
  assert.ok(gateHidden(events).has(2));
  assert.deepEqual(foldPlans(events).get("p1")!.reload?.state, "ready");
});

test("schedule suggestion and errors in both languages", () => {
  const now = new Date(2026, 10, 29, 14, 40).getTime();
  assert.equal(new Date(suggestScheduleAt(now)).getHours(), 16, "next full hour at least 30 min away");
  const e = Object.assign(new Error("Bad order."), { body: { he: "סדר לא תקין." } });
  assert.deepEqual(bilingualError(e), { he: "סדר לא תקין.", en: "Bad order." });
  assert.deepEqual(bilingualError(new Error("x")), { he: "x", en: "x" });
});
