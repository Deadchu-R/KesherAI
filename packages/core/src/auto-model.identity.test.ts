import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { AutoModel, pickAlternative, type AutoModelDeps, type AutoModelRow } from "./auto-model.js";
import { askWithFallback, poolAsk, PoolNotReady, type PoolAskSource } from "./auto-pool-ask.js";
import { clearModelGone, markModelGone } from "./model-gone.js";
import { usageStop, type UsageStopDeps } from "./usage-stop.js";
import type { AskJson } from "./tool-router.js";

async function capture(run: () => unknown) {
  try {
    return { value: (await run()) ?? null };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return { name: error.name, message: error.message };
  }
}

type Card = NonNullable<ReturnType<UsageStopDeps["cards"]>>;

async function usageCase(input: { current?: Record<string, unknown>; cards?: string; changes: unknown[]; fail?: boolean }) {
  const calls: unknown[] = [];
  let saved = input.current;
  let pending: { tool: Parameters<Card["askOwner"]>[0]; args: Record<string, unknown> } | undefined;
  const run = usageStop({
    current: () => saved as ReturnType<UsageStopDeps["current"]>,
    save: async (change) => {
      calls.push({ save: change });
      if (input.fail) throw new Error("save refused");
      saved = { ...saved, ...change };
    },
    cards: () => input.cards === "missing" ? undefined : {
      askOwner(tool, args, preview) {
        calls.push({ tool: { risk: tool.risk, spec: tool.spec }, args, preview });
        if (input.cards === "full") return undefined;
        pending = { tool, args };
        return {} as NonNullable<ReturnType<Card["askOwner"]>>;
      },
      withdraw(name) {
        calls.push({ withdraw: name });
        pending = undefined;
      },
    },
    notify: (text) => calls.push({ notify: text }),
  });
  const results = [];
  for (const change of input.changes) {
    results.push(await capture(() => {
      if (change === "approve") {
        const job = pending;
        pending = undefined;
        return job?.tool.run(job.args, {} as Parameters<typeof job.tool.run>[1]);
      }
      return run(change as Parameters<typeof run>[0]);
    }));
  }
  return { results, calls, saved: saved ?? null };
}

const signal = (aborted = false) => aborted ? AbortSignal.abort() : new AbortController().signal;
const answer = '{"need":"code","long":true}';

async function poolCase(input: { enabled?: unknown; role?: unknown; stopped?: boolean; keep?: string[]; throttle?: string; state?: unknown; aborted?: boolean }) {
  const calls: unknown[] = [];
  const source: PoolAskSource = {
    enabled: () => (input.enabled ?? true) as boolean,
    gateRole: async () => ("role" in input ? input.role : "gate") as Awaited<ReturnType<PoolAskSource["gateRole"]>>,
    pool: {
      status: () => ({ stopped: input.stopped ?? false, keep: (input.keep ?? []) as ReturnType<PoolAskSource["pool"]["status"]>["keep"], throttle: input.throttle ?? "none" }),
      modelState: () => (input.state ?? "ready") as ReturnType<PoolAskSource["pool"]["modelState"]>,
    },
    complete: async (role, messages, options, stop) => {
      calls.push({ role, messages, options, aborted: stop?.aborted });
      return answer;
    },
  };
  const result = await capture(() => poolAsk(source)("system", "שלום", { type: "object" }, signal(input.aborted)));
  return { result, calls };
}

async function fallbackCase(input: { first: string; next?: string; aborted?: boolean; stopDuringFirst?: boolean }) {
  const calls: unknown[] = [];
  const controller = new AbortController();
  if (input.aborted) controller.abort();
  const first: AskJson = async (system, user, schema, stop, options) => {
    calls.push({ asker: "first", system, user, schema, aborted: stop.aborted, options });
    if (input.stopDuringFirst) controller.abort();
    if (input.first === "busy") throw new PoolNotReady("busy");
    if (input.first === "timeout") throw new Error("timeout");
    if (input.first === "lookalike") throw Object.assign(new Error("busy"), { name: "PoolNotReady" });
    return input.first;
  };
  const next: AskJson | undefined = input.next === undefined ? undefined : async (system, user, schema, stop, options) => {
    calls.push({ asker: "next", system, user, schema, aborted: stop.aborted, options });
    return input.next!;
  };
  const options = { temperature: 0 };
  const result = await capture(() => askWithFallback(first, next)("system", "שלום", {}, controller.signal, options));
  return { result, calls };
}

const QWEN = ".kesher-tmp/Qwen3.6-27B-Q4_K_M.gguf";
const DICTA = ".kesher-tmp/DictaLM-3.0-24B-Q4_K_M.gguf";
const QWEN_ID = "llamacpp/Qwen3.6-27B-Q4_K_M";
const DICTA_ID = "llamacpp/DictaLM-3.0-24B-Q4_K_M";

const listed = [
  { id: QWEN_ID, providerId: "llamacpp", name: "Qwen3.6-27B-Q4_K_M", category: "chat", location: "local" },
  { id: "google/gemini-flash-latest", providerId: "google", name: "Gemini Flash", category: "chat", location: "cloud" },
  { id: "google/imagen-4", providerId: "google", name: "Imagen 4", category: "chat", location: "cloud" },
  { id: "llamacpp-beside/Qwen3.5-2B", providerId: "llamacpp-beside", name: "Qwen3.5-2B", category: "chat" },
  { id: "server/שיחה", providerId: "server", name: "סיפור-IQ4_XS.GGUF", category: null, location: "server" },
  { id: "agent/chat", providerId: "agent", name: "Agent" },
  { id: "device-peer/chat", providerId: "device-peer", name: "Device" },
  { id: "other/chat", providerId: "other", name: "An EMBED Model" },
  { id: "other/vision", providerId: "other", name: "Vision", category: "image" },
  { id: "other/speech", providerId: "other", name: "TTS" },
  { id: "other/base2", providerId: "other", name: "Base" },
  { id: "other/deliver", providerId: "other", name: "" },
  { id: "other/wrong-category", providerId: "other", name: "Wrong category", category: 7 },
];
const files = [
  { path: QWEN, name: "Qwen3.6-27B-Q4_K_M.gguf", sizeGiB: 16.5 },
  { path: DICTA, name: "DictaLM-3.0-24B-Q4_K_M.gguf", sizeGiB: 14 },
  { path: ".kesher-tmp/helper.gguf", name: "Helper.gguf", sizeGiB: 1.3 },
  { path: ".kesher-tmp/whisper.gguf", name: "WHISPER.gguf", sizeGiB: 4 },
  { path: "models\\מודל  חדש.GGUF", name: "מודל  חדש-F16.GGUF", sizeGiB: 2 },
];

type Step = { op: string; screen?: boolean; text?: string; recent?: string; music?: boolean; groups?: string[];
  current?: string; noCloud?: boolean; id?: string; path?: string; time?: number };

async function modelCase(input: {
  listed: typeof listed; files: typeof files; steps: Step[]; strengths?: Record<string, unknown>;
  noEngine?: boolean; failList?: boolean; failFiles?: boolean; failLoad?: boolean; askers?: string[]; gone?: string[];
}) {
  const original = Date.now;
  let now = 100_000;
  Date.now = () => now;
  let loaded = QWEN;
  const calls: unknown[] = [];
  const settings = { strengths: input.strengths ?? {}, cloudKinds: ["research"] };
  const asker = (name: string): AskJson | undefined => input.askers?.includes(name) ? async (system, user, schema, stop) => {
    calls.push({ asker: name, system, user, schema, aborted: stop.aborted });
    if (name === "pool") throw new PoolNotReady("busy");
    return answer;
  } : undefined;
  const auto = new AutoModel({
    registry: () => ({
      list: () => ["llamacpp", "google", "server"].map((id) => ({ config: { id } })),
      listAllModels: async (timeout: number) => {
        calls.push({ list: timeout });
        if (input.failList) throw new Error("list refused");
        return { models: input.listed };
      },
    }) as unknown as ReturnType<AutoModelDeps["registry"]>,
    engine: () => input.noEngine ? undefined : ({
      loaded: () => ({ running: true, path: loaded }),
      localModels: async () => {
        if (input.failFiles) throw new Error("files refused");
        return input.files;
      },
      loadMain: async (path: string, options: unknown) => {
        calls.push({ load: path, options });
        if (input.failLoad) throw new Error("load refused");
        now += 12_500;
        loaded = path;
        return path === QWEN ? QWEN_ID : DICTA_ID;
      },
    }) as unknown as ReturnType<AutoModelDeps["engine"]>,
    settings: () => settings as ReturnType<AutoModelDeps["settings"]>,
    besideAsk: () => asker("beside"),
    mainAsk: () => asker("main"),
    poolAsk: () => asker("pool"),
  });
  const results = [];
  try {
    for (const id of input.gone ?? []) markModelGone(id);
    for (const step of input.steps) {
      results.push(await capture(() => {
        switch (step.op) {
          case "models": return auto.models(step.screen);
          case "pick": return auto.pick("chat", { text: step.text ?? "", recent: step.recent, groups: step.groups ?? [], music: step.music, current: step.current ?? QWEN_ID, noCloud: step.noCloud ?? false });
          case "load": return auto.load(step.path ?? DICTA, "שיר");
          case "alternative": return auto.alternativeTo(step.id ?? QWEN_ID, step.noCloud ?? false);
          case "critic": return auto.criticFor(step.id ?? QWEN_ID, step.noCloud ?? false);
          case "forget": return auto.forget("chat");
          case "advance": now += step.time!; return;
        }
      }));
    }
  } finally {
    clearModelGone();
    Date.now = original;
  }
  return { results, calls };
}

test("auto_model Rust identity fixture", async () => {
  const cases: unknown[] = [];
  const record = async <T>(kind: string, input: T, run: (input: T) => unknown) => {
    cases.push({ kind, input, output: await run(input) });
  };
  for (const input of [
    { rows: [], failed: "", wanted: [] },
    { rows: [{ id: "a/1", strengths: ["hebrew"], loaded: true }, { id: "a/2", strengths: ["hebrew"], loaded: true }], failed: "a/old", wanted: ["hebrew"] },
    { rows: [{ id: "a/1", strengths: [], loaded: true }, { id: "b/עברית", strengths: ["hebrew"], loaded: false }], failed: "a/old", wanted: ["hebrew"] },
    { rows: [{ id: "a/1", strengths: [], loaded: false }, { id: "b/2", strengths: [], loaded: true }], failed: "a/old", wanted: [] },
    { rows: [{ id: "b/1", strengths: [], loaded: true }, { id: "a/2", strengths: [], loaded: true }], failed: "a/old", wanted: [] },
    { rows: [{ id: "a/1", strengths: [], loaded: "yes" }, { id: "b/2", strengths: [], loaded: false }], failed: "b/old", wanted: [] },
  ]) {
    await record("pickAlternative", input, (i) => pickAlternative(i.rows as AutoModelRow[], i.failed, i.wanted) ?? null);
  }
  for (const why of ["busy", "", "עסוק"]) {
    await record("PoolNotReady", why, (reason) => capture(() => { throw new PoolNotReady(reason); }));
  }
  for (const input of [
    { role: "chat" }, { enabled: false }, { role: null }, { role: "" }, { state: "busy" }, { state: "unloaded" },
    { stopped: true }, { throttle: "pause" }, { stopped: true, keep: ["gate"] },
    { stopped: true, keep: ["gate"], throttle: "pause" }, { state: 123 }, { aborted: true },
  ]) await record("poolAsk", input, poolCase);
  for (const input of [
    { first: "busy", next: "next" }, { first: "pool", next: "next" }, { first: "timeout", next: "next" },
    { first: "busy", next: "next", aborted: true }, { first: "busy", next: "next", stopDuringFirst: true },
    { first: "busy" }, { first: "", next: "הבא" }, { first: "lookalike", next: "next" },
  ]) await record("askWithFallback", input, fallbackCase);
  for (const input of [
    { changes: [{}, 7, null, { weekMax: null }] },
    { current: { fiveHourMax: 80, weekMax: 85 }, changes: [{ fiveHourMax: 100 }, { fiveHourMax: 100 }, "approve", { fiveHourMax: 80 }, { fiveHourMax: 100 }] },
    { changes: [{ fiveHourMax: 70, weekMax: 100 }, { weekMax: 60 }, "approve"] },
    { cards: "missing", changes: [{ weekMax: 100 }, { fiveHourMax: 70 }] },
    { cards: "full", changes: [{ fiveHourMax: 100 }] },
    { fail: true, changes: [{ weekMax: 60 }, { weekMax: 100 }, "approve"] },
    { current: { weekMax: "85" }, changes: [{ weekMax: "90" }, { weekMax: "עברית" }, { weekMax: "60" }, { weekMax: 9 }] },
  ]) await record("usageStop", input, usageCase);
  for (const input of [
    { listed, files, steps: [
      { op: "models" }, { op: "models", screen: true }, { op: "alternative" }, { op: "alternative", noCloud: true },
      { op: "critic" }, { op: "critic", noCloud: true },
      { op: "pick", text: "תכתוב לי שיר על הים ותעשה ממנו שיר", groups: ["audio"], music: true },
      { op: "load" }, { op: "pick", text: "תקצר קצת", current: DICTA_ID },
      { op: "forget" }, { op: "pick", text: "what do you think", current: DICTA_ID },
      { op: "load", path: QWEN }, { op: "models" }, { op: "advance", time: 60_000 }, { op: "models" },
      { op: "advance", time: 1 }, { op: "models" },
      { op: "models", screen: true }, { op: "models", screen: true },
    ] },
    { listed, files, gone: ["server/שיחה", "google/gemini-flash-latest"], steps: [
      { op: "models" }, { op: "alternative" }, { op: "critic" },
    ] },
    { listed, files, strengths: { [DICTA_ID]: ["hebrew", "fast"], [QWEN_ID]: [] }, steps: [{ op: "models" }] },
    { listed, files, strengths: { [DICTA_ID]: null }, steps: [{ op: "models" }] },
    { listed, files, askers: ["pool", "beside", "main"], steps: [
      { op: "pick", text: "please answer", recent: "Earlier" }, { op: "pick", text: "please answer", recent: "Earlier" },
    ] },
    { listed, files, askers: ["main"], steps: [{ op: "pick", text: "please answer" }] },
    { listed: [], files: [], noEngine: true, steps: [{ op: "models" }, { op: "load" }, { op: "pick" }, { op: "critic" }, { op: "alternative" }] },
    { listed, files, failList: true, failFiles: true, failLoad: true, steps: [{ op: "models" }, { op: "load" }, { op: "models" }] },
  ] satisfies Parameters<typeof modelCase>[0][]) await record("AutoModel", input, modelCase);
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("auto_model", cases);
  assert.deepEqual(readGolden("auto_model").map((c: unknown) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
