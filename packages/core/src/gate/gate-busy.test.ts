/*
 * The gate's busy-PC choices (smaller model / wait / schedule), reordering a plan before it starts, one GPU model at
 * a time (unload the chat model for a media step, load it back after) and the Hebrew → English input translation.
 * Everything runs on fakes: no models, no GPU.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { GatePlanUpdate } from "@kesher/shared";
import { HeavyGate } from "../heavy-gate.js";
import { pickSmaller, type ManifestEntry } from "./manifest.js";
import { checkOrder, validatePlan } from "./plan.js";
import { PlanRunner, type GateBusy, type PlanRunnerDeps } from "./plan-runner.js";
import { ChatGate } from "./chat-gate.js";
import { protect, restore, translateInput } from "./translate-in.js";
import { readWhen } from "../routes/gate.js";

const MODELS: ManifestEntry[] = [
  { name: "qwen", kind: "chat", vramMb: 9000, loadSec: 30, measured: true, path: "/m/qwen.gguf" },
  { name: "qwen-big", kind: "chat", vramMb: 20_000, loadSec: 60, measured: true, path: "/m/qwen-big.gguf" },
  { name: "qwen-mid", kind: "chat", vramMb: 14_000, loadSec: 45, measured: true, path: "/m/qwen-mid.gguf" },
  { name: "image", kind: "image", vramMb: 9000, loadSec: 20, measured: false, tool: "generate_image" },
  { name: "music", kind: "music", vramMb: 7000, loadSec: 25, measured: false, tool: "make_music" },
];
const step = (id: string, kind: string, model: string, dependsOn: string[] = []) => ({ id, kind, model, input: `make ${id}`, dependsOn, estSec: 10 });
const plan = (...steps: ReturnType<typeof step>[]) => {
  const r = validatePlan({ steps }, MODELS);
  if (!r.ok) throw new Error(r.error);
  return r.plan;
};
const GAME: GateBusy = { he: "משחק פועל", en: "a game is running", soft: true };
const tick = () => new Promise((r) => setTimeout(r, 0));

/** A runner's PC side made of fakes; `sleep` yields once so the test can act between checks. */
function harness(over: Partial<PlanRunnerDeps> = {}) {
  const events: GatePlanUpdate[] = [];
  const calls: string[] = [];
  const models = MODELS.map((m) => ({ ...m }));
  const deps: PlanRunnerDeps = {
    gate: new HeavyGate(),
    model: (name) => models.find((m) => m.name === name),
    models: () => models,
    load: async (e) => void calls.push(`load ${e.name}`),
    unload: async (e) => void calls.push(`unload ${e.name}`),
    run: async (s) => (calls.push(`run ${s.id}:${s.model}`), { ref: `a.${s.id}` }),
    busy: async () => undefined,
    freeVramMb: async () => 24_000,
    emit: (u) => void events.push(u),
    sleep: tick,
    ...over,
  };
  return { deps, events, calls, models };
}
const paused = (events: GatePlanUpdate[]) => events.filter((e): e is Extract<GatePlanUpdate, { phase: "paused" }> => e.phase === "paused");
async function until(cond: () => boolean, tries = 200): Promise<void> {
  for (let i = 0; i < tries && !cond(); i++) await tick();
  assert.ok(cond(), "condition never came true");
}

// ---- smaller model ----

test("pickSmaller: the biggest smaller model of the same kind that fits; none → why", () => {
  const big = MODELS[1]!;
  const fit = pickSmaller(big, MODELS, 16_000);
  assert.ok("entry" in fit && fit.entry.name === "qwen-mid", "the least quality given up");
  const tight = pickSmaller(big, MODELS, 10_000);
  assert.ok("entry" in tight && tight.entry.name === "qwen");
  const none = pickSmaller(big, MODELS, 4000);
  assert.ok("why" in none && /Even the smallest \(qwen\) needs/.test(none.why.en) && /הקטן ביותר/.test(none.why.he));
  const media = pickSmaller(MODELS[3]!, MODELS, 24_000);
  assert.ok("why" in media && /No smaller image model/.test(media.why.en));
  assert.ok("entry" in pickSmaller(big, MODELS, undefined), "no memory reading: a smaller one is offered");
});

test("busy: the card gets the reason and the choices; holding, nothing starts by itself when the PC frees", async () => {
  let game = true;
  const h = harness({ holdWhenBusy: true, busy: async () => (game ? GAME : undefined), freeVramMb: async () => 21_000 });
  const r = new PlanRunner(plan(step("a", "chat", "qwen-big")), h.deps);
  const done = r.start();
  await until(() => paused(h.events).length > 0);
  const first = paused(h.events)[0]!;
  assert.equal(first.reason.en, "a game is running");
  assert.deepEqual([first.choices?.mode, first.choices?.smaller], ["hold", "qwen-mid"]);
  game = false;
  await until(() => paused(h.events).some((p) => p.choices?.free));
  assert.ok(!h.calls.some((c) => c.startsWith("run")), "on hold: it waits for a choice");
  assert.equal(r.waitUntilFree(), true, "wait when already free starts at once");
  assert.equal(await done, "done");
  assert.deepEqual(h.calls, ["load qwen-big", "run a:qwen-big"]);
});

test("busy → smaller model: the step moves to it and runs beside the game when it fits", async () => {
  const h = harness({ holdWhenBusy: true, busy: async () => GAME, freeVramMb: async () => 16_000 });
  const r = new PlanRunner(plan(step("a", "chat", "qwen-big")), h.deps);
  const done = r.start();
  await until(() => !!r.wait());
  const picked = r.useSmaller();
  assert.deepEqual(picked, { ok: true, model: "qwen-mid" });
  assert.equal(await done, "done");
  assert.deepEqual(h.calls, ["load qwen-mid", "run a:qwen-mid"]);
  const m = h.events.find((e): e is Extract<GatePlanUpdate, { phase: "model" }> => e.phase === "model");
  assert.equal(m?.model, "qwen-mid");
  assert.equal(m?.estSec, 1, "the estimate drops by the load-time difference (never below 1 s)");
});

test("busy → smaller model refused when none fits (the reason is on the disabled button)", async () => {
  const h = harness({ holdWhenBusy: true, busy: async () => GAME, freeVramMb: async () => 2000 });
  const r = new PlanRunner(plan(step("a", "image", "image")), h.deps);
  void r.start();
  await until(() => !!r.wait());
  assert.match(r.wait()!.choices.smallerWhy!.en, /No smaller image model/);
  const res = r.useSmaller();
  assert.ok(!res.ok && /No smaller image model/.test(res.error.en));
  r.cancel();
});

test("busy → wait until free: starts by itself the moment the PC is free", async () => {
  let game = true;
  const h = harness({ holdWhenBusy: true, busy: async () => (game ? GAME : undefined) });
  const r = new PlanRunner(plan(step("a", "image", "image")), h.deps);
  const done = r.start();
  await until(() => !!r.wait());
  assert.equal(r.waitUntilFree(), true);
  await until(() => paused(h.events).some((p) => p.choices?.mode === "wait"));
  assert.ok(!h.calls.includes("run a:image"), "still busy");
  game = false;
  assert.equal(await done, "done");
  assert.ok(h.calls.includes("run a:image"));
});

test("busy → schedule: holds until the time even when free, then resumes the step; cancel puts it on hold", async () => {
  let now = 1_000_000;
  let game = true;
  const h = harness({ holdWhenBusy: true, busy: async () => (game ? GAME : undefined), now: () => now });
  const r = new PlanRunner(plan(step("a", "image", "image")), h.deps);
  const done = r.start();
  await until(() => !!r.wait());
  assert.equal(r.schedule(now + 3_600_000), true);
  await until(() => r.wait()?.choices.mode === "scheduled");
  assert.equal(r.wait()!.choices.at, now + 3_600_000);
  game = false;
  for (let i = 0; i < 5; i++) await tick();
  assert.ok(!h.calls.includes("run a:image"), "free, but its time has not come");
  assert.equal(r.unschedule(), true);
  await until(() => r.wait()?.choices.mode === "hold");
  assert.equal(r.schedule(now + 60_000), true);
  now += 61_000;
  assert.equal(await done, "done");
  assert.ok(h.calls.includes("run a:image"));
});

test("gate: schedule makes an item for the Scheduled list; reschedule and cancel change it", async () => {
  let game = true;
  const settings = { on: true, model: "", threads: 0, translate: false };
  const ask = async () => JSON.stringify({ steps: [step("s1", "image", "image")] });
  const pc = { gate: new HeavyGate(), busy: async () => (game ? GAME : undefined), freeVramMb: async () => 24_000, unloadMedia: async () => undefined, unloadMain: async () => undefined };
  const g = new ChatGate({ settings: () => settings, ask: () => ask, modelId: () => "g", paused: () => false, pc, planStartDelayMs: 0 });
  const updates: GatePlanUpdate[] = [];
  let planId = "";
  await g.plan("make a thumbnail", { chatId: "c1", manifest: async () => MODELS.map((m) => ({ ...m })), loadModel: async () => undefined, runStep: async (s) => ({ ref: s.id }), emit: (id, u) => ((planId = id), void updates.push(u)) });
  await until(() => updates.some((u) => u.phase === "paused"));
  assert.equal(g.schedule("other-chat", planId, Date.now() + 60_000), false, "another chat cannot touch it");
  const at = Date.now() + 3_600_000;
  assert.equal(g.schedule("c1", planId, at), true);
  assert.deepEqual(g.scheduled().map((x) => [x.id, x.chatId, x.stepId, x.due, x.afterFree]), [[planId, "c1", "s1", at, false]]);
  assert.equal(g.reschedule(planId, "free"), true);
  assert.deepEqual(g.scheduled().map((x) => [x.due, x.afterFree]), [[undefined, true]]);
  assert.equal(g.unschedule(planId), true);
  assert.deepEqual(g.scheduled(), [], "cancelled: the plan is on hold again");
  assert.equal(g.reschedule(planId, at), false, "only a scheduled step can be rescheduled");
  // Scheduled "when free": the game ends → the step resumes.
  g.schedule("c1", planId, "free");
  game = false;
  await until(() => updates.some((u) => u.phase === "done"));
  assert.ok(updates.some((u) => u.phase === "stepDone"));
});

test("readWhen: a time 30 s to 30 days ahead, or after-free; anything else is refused in both languages", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  assert.equal(readWhen({ afterFree: true }, now), "free");
  assert.equal(readWhen({ at: "2026-11-29T13:00:00Z" }, now), now + 3_600_000);
  for (const bad of [{ at: "2026-11-29T12:00:10Z" }, { at: "2027-02-01T00:00:00Z" }, { at: "soon" }, {}]) {
    const r = readWhen(bad, now);
    assert.ok(typeof r === "object" && r.error && r.he, JSON.stringify(bad));
  }
});

// ---- reorder ----

test("checkOrder: every step once, each after the steps it uses (clear message in both languages)", () => {
  const p = plan(step("img", "image", "image"), step("song", "music", "music"), step("vid", "image", "image", ["img"]));
  const ok = checkOrder(p.steps, ["song", "img", "vid"]);
  assert.ok(ok.ok && ok.steps.map((s) => s.id).join() === "song,img,vid");
  const broken = checkOrder(p.steps, ["vid", "img", "song"]);
  assert.ok(!broken.ok && /uses the image step's result/.test(broken.error.en) && /חייב לבוא אחריו/.test(broken.error.he));
  assert.equal(checkOrder(p.steps, ["img", "song"]).ok, false);
  assert.equal(checkOrder(p.steps, ["img", "img", "vid"]).ok, false);
});

test("reorder: before the start the new order runs; after the start it is refused", async () => {
  const h = harness({ startDelayMs: 1000 });
  const r = new PlanRunner(plan(step("img", "image", "image"), step("song", "music", "music")), h.deps);
  const done = r.start();
  assert.deepEqual(r.reorder(["song", "img"]), { ok: true });
  assert.equal(await done, "done");
  assert.deepEqual(h.calls.filter((c) => c.startsWith("run")), ["run song:music", "run img:image"]);
  assert.ok(h.events.some((e) => e.phase === "reordered"));
  const late = r.reorder(["img", "song"]);
  assert.ok(!late.ok && /already started/.test(late.error.en));
});

test("reorder while the first step waits for room: the new first step goes", async () => {
  // Only the image step is too big; moving the song first lets it run while the image waits.
  const h = harness({ holdWhenBusy: true, freeVramMb: async () => 8000 });
  const r = new PlanRunner(plan(step("img", "image", "image"), step("song", "music", "music")), h.deps);
  void r.start();
  await until(() => r.wait()?.stepId === "img");
  assert.deepEqual(r.reorder(["song", "img"]), { ok: true });
  await until(() => h.calls.includes("run song:music"));
  assert.equal(r.started(), true);
  r.cancel();
});

// ---- one GPU model at a time ----

test("media step with short memory: the chat model is unloaded first and loaded back after the plan (reload line)", async () => {
  let freed = 0;
  const h = harness({ freeVramMb: async () => 4000, ownVramMb: async () => 9000, freeOwn: async () => void freed++ });
  h.models.find((m) => m.name === "qwen")!.loaded = true;
  assert.equal(await new PlanRunner(plan(step("img", "image", "image")), h.deps).start(), "done");
  assert.equal(freed, 1);
  assert.deepEqual(h.calls, ["load image", "run img:image", "unload image", "load qwen"]);
  const reload = h.events.filter((e): e is Extract<GatePlanUpdate, { phase: "reload" }> => e.phase === "reload");
  assert.deepEqual(reload.map((e) => [e.model, e.state]), [["qwen", "loading"], ["qwen", "ready"]]);
});

test("no reload when there was room, or when a later chat step loaded its own model", async () => {
  const roomy = harness();
  roomy.models.find((m) => m.name === "qwen")!.loaded = true;
  await new PlanRunner(plan(step("img", "image", "image")), roomy.deps).start();
  assert.ok(!roomy.events.some((e) => e.phase === "reload"));
  const h = harness({ freeVramMb: async () => 4000, ownVramMb: async () => 30_000, freeOwn: async () => undefined });
  h.models.find((m) => m.name === "qwen")!.loaded = true;
  await new PlanRunner(plan(step("img", "image", "image"), step("txt", "chat", "qwen-mid", ["img"])), h.deps).start();
  assert.ok(!h.events.some((e) => e.phase === "reload"), "qwen-mid is the chat's model now");
});

// ---- input translation ----

test("protect/restore: code blocks, inline code, links, paths, file names and Latin names stay as written", () => {
  const text = "תקן את הבאג ב-src/app.ts בפונקציה `loadModel` עם Qwen3.8, ראה https://x.dev/a?b=1 ו-C:\\Models\\q.gguf\n```ts\nconst שלום = 1;\n```";
  const p = protect(text);
  for (const k of ["src/app.ts", "`loadModel`", "Qwen3.8", "https://x.dev/a?b=1", "C:\\Models\\q.gguf", "```ts\nconst שלום = 1;\n```"]) assert.ok(p.kept.includes(k), k);
  assert.ok(!/loadModel|Qwen|https|```/.test(p.text));
  assert.equal(restore(p.text, p.kept), text);
  assert.equal(restore(p.text.replace("⟦0⟧", ""), p.kept), undefined, "a lost placeholder");
  assert.equal(restore(`${p.text} ⟦0⟧`, p.kept), undefined, "a doubled placeholder");
});

test("translateInput: English with the kept pieces put back; a lost placeholder, Hebrew left or a timeout → none", async () => {
  const text = "תקן את src/app.ts ב-`loadModel`";
  const fine = async (_s: string, user: string) => JSON.stringify({ en: user.replace("תקן את", "Fix").replace("ב-", "in ") });
  assert.equal(await translateInput(fine, text), "Fix src/app.ts in `loadModel`");
  assert.equal(await translateInput(async () => JSON.stringify({ en: "Fix the file" }), text), undefined);
  assert.equal(await translateInput(async () => JSON.stringify({ en: "Fix ⟦0⟧ בבקשה ⟦1⟧" }), text), undefined);
  assert.equal(await translateInput(() => new Promise(() => undefined), text, undefined, 20), undefined);
  assert.equal(await translateInput(fine, "fix src/app.ts"), undefined, "no Hebrew: nothing to do");
  assert.equal(await translateInput(fine, "```\n// הערה\n```"), undefined, "only code: nothing to translate");
});

test("gate: the input translator only with gate.translate on and a Hebrew message", () => {
  const settings = { on: true, model: "", threads: 0, translate: false };
  const pc = { gate: new HeavyGate(), busy: async () => undefined, freeVramMb: async () => undefined, unloadMedia: async () => undefined, unloadMain: async () => undefined };
  const g = new ChatGate({ settings: () => settings, ask: () => async () => "{}", modelId: () => "g", paused: () => false, pc });
  assert.equal(g.inputTranslatorFor("שלום"), undefined);
  settings.translate = true;
  assert.ok(g.inputTranslatorFor("שלום"));
  assert.equal(g.inputTranslatorFor("hello"), undefined);
});

// ---- scheduled steps survive a restart ----

test("restart: a scheduled step is kept, comes back in the Scheduled list, does not redo finished steps, and runs when free", async () => {
  let game = false;
  const settings = { on: true, model: "", threads: 0, translate: false };
  const ask = async () => JSON.stringify({ steps: [step("s1", "image", "image"), step("s2", "music", "music")] });
  const pc = { gate: new HeavyGate(), busy: async () => (game ? GAME : undefined), freeVramMb: async () => 24_000, unloadMedia: async () => undefined, unloadMain: async () => undefined };
  // The file, in memory: what the first run saved is what the second reads.
  let file: unknown[] = [];
  const store = { load: () => structuredClone(file) as never, save: (items: readonly unknown[]) => void (file = structuredClone(items as unknown[])) };
  const ran: string[] = [];
  const updates: GatePlanUpdate[] = [];
  const chat = (id: string) => ({ chatId: id, manifest: async () => MODELS.map((m) => ({ ...m })), loadModel: async () => undefined, runStep: async (s: { id: string }) => (ran.push(s.id), game = true, { ref: s.id }), emit: (_p: string, u: GatePlanUpdate) => void updates.push(u) });
  const first = new ChatGate({ settings: () => settings, ask: () => ask, modelId: () => "g", paused: () => false, pc, planStartDelayMs: 0, store });
  await first.plan("an image, then a song", chat("c1"));
  await until(() => updates.some((u) => u.phase === "paused"));
  assert.deepEqual(ran, ["s1"], "the first step ran; the second waits for the game");
  assert.deepEqual(first.scheduled(), [], "nothing is scheduled before the choice");
  const [id] = [...(first as unknown as { plans: Map<string, unknown> }).plans.keys()];
  assert.equal(first.schedule("c1", id!, "free"), true);
  assert.equal(file.length, 1, "saved when it was scheduled");

  // KesherAI restarts: a new gate reads the file.
  updates.length = 0;
  const second = new ChatGate({ settings: () => settings, ask: () => ask, modelId: () => "g", paused: () => false, pc, planStartDelayMs: 0, store });
  assert.equal(await second.restore((chatId) => (chatId === "c1" ? chat("c1") : undefined)), 1);
  assert.deepEqual(second.scheduled().map((x) => [x.id, x.chatId, x.stepId, x.afterFree]), [[id, "c1", "s2", true]]);
  assert.ok(!updates.some((u) => u.phase === "start"), "the plan does not say it started again");
  game = false;
  await until(() => updates.some((u) => u.phase === "done"));
  assert.deepEqual(ran, ["s1", "s2"], "s1 was not run again");
  assert.deepEqual(file, [], "a finished plan leaves the file");

  // A plan whose chat is gone is dropped, and a damaged file gives nothing.
  file = [{ planId: "x", chatId: "gone", plan: { steps: [step("s1", "image", "image")] }, snapshot: { states: {}, results: {}, stepId: "s1", afterFree: true } }, { nonsense: true }];
  const third = new ChatGate({ settings: () => settings, ask: () => ask, modelId: () => "g", paused: () => false, pc, planStartDelayMs: 0, store });
  assert.equal(await third.restore(() => undefined), 0);
  assert.deepEqual(file, []);
});
