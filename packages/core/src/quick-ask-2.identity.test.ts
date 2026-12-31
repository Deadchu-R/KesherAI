import assert from "node:assert/strict";
import test from "node:test";
import { privacyModeOf } from "@kesher/shared";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { setPrivacyGuard } from "./privacy-guard.js";
import { QuickAsk, jsonOnly, parseAsk, pickQuickModel, quickLocalAllowed, type AskInput, type AskResult, type QuickAskDeps } from "./quick-ask.js";

const gpu = "quickask|gpu|dummy";
const cpu = "quickask|cpu|dummy";
const cloud = "sample/first";
const next = "sample/next";
const schema = { type: "object", properties: { move: { type: "string" } } };
const fence = String.fromCharCode(96).repeat(3);
const ask = (prefer = "auto", extra: Partial<AskInput> = {}): AskInput => ({ prompt: "ימינה?", maxTokens: 30, prefer, ...extra });

type Reply = { text?: string; error?: string; delay?: number; args?: Record<string, unknown> };
type Scenario = {
  name: string;
  asks: AskInput[];
  local?: boolean;
  noLocal?: boolean;
  models?: string[];
  replies?: Record<string, Reply>;
  phone?: { game: boolean; cpu?: { loaded: boolean; allowedToLoad: boolean }; gpu?: { loaded: boolean } };
  quotaOut?: Record<string, string>;
  consent?: boolean;
  named?: boolean;
  slots?: number;
  parallel?: boolean;
  timeout?: number;
  thinkTimeout?: number;
  queueTimeout?: number;
  newDay?: boolean;
};

async function run(input: Scenario): Promise<unknown> {
  const seen: unknown[] = [];
  const log: string[] = [];
  let running = 0;
  let most = 0;
  let now = 0;
  const deps: QuickAskDeps = {
    now: () => now,
    log: (line) => { log.push(line); },
    localAllowed: (id) => !!input.local && !id?.endsWith("|large"),
    localModel: (choice) => {
      if (input.noLocal) return undefined;
      if (choice?.model === "missing") return { error: "No local model matches" };
      return ["quickask", choice?.device ?? "gpu", choice?.model ?? "dummy"].join("|");
    },
    cloudModels: () => input.models ?? [cloud, next],
    cloudQuotaOut: (id) => input.quotaOut?.[id],
    localSlots: () => input.slots ?? 1,
    turn: (id, think) => async (req) => {
      if (!input.parallel) seen.push([id, think ?? null, req]);
      const reply = input.replies?.[id] ?? { text: "כן" };
      most = Math.max(most, ++running);
      try {
        if (reply.delay) await new Promise((resolve) => setTimeout(resolve, reply.delay));
        if (reply.error) throw new Error(reply.error);
        return { text: reply.text ?? "", toolCalls: reply.args ? [{ id: "fixture", name: "answer", arguments: reply.args }] : [] };
      } finally {
        running--;
      }
    },
    ...(input.phone && { phone: async () => ({ state: input.phone!, cpuId: cpu, gpuId: gpu }) }),
    ...(input.named && {
      named: async (provider, options) => {
        if (options.used >= 2) return { error: "Daily cap for " + provider + "." };
        return {
          model: provider + "/" + (options.model ?? "dummy"),
          run: async ({ signal: _signal, ...req }) => {
            seen.push([provider, options, req]);
            return { ok: true, text: req.schemaLine ? fence + 'json\n{"move":"שמאלה"}\n' + fence : "<think>בדיקה</think> כן" };
          },
        };
      },
    }),
  };
  const quick = new QuickAsk(deps, input.timeout, input.thinkTimeout, input.queueTimeout);
  setPrivacyGuard(() => ({ mode: privacyModeOf(undefined), neverSend: [], codeMayTrain: () => input.consent === true }));
  try {
    const answers: AskResult[] = [];
    if (input.parallel) {
      answers.push(...await Promise.all(input.asks.map((request) => quick.ask(request))));
      log.sort();
      answers.sort((a, b) => Number(b.ok) - Number(a.ok));
    } else {
      for (const request of input.asks) answers.push(await quick.ask(request));
    }
    const quota = quick.quota() ?? null;
    now += 86_400_000;
    return { answers, seen, log, quota, most, ...(input.newDay && { nextDay: quick.quota() ?? null }) };
  } finally {
    setPrivacyGuard(undefined);
  }
}

async function buildCases(): Promise<unknown[]> {
  const cases: unknown[] = [];
  const add = (fn: string, input: unknown, out: unknown): void => { cases.push({ fn, in: input, out }); };
  const allowance = { game: false, inWindow: false, daytime: true };
  for (const change of [{}, { bytes: 0 }, { bytes: -1 }, { bytes: 1 }, { bytes: 4.5 * 1024 ** 3 },
    { bytes: 8 * 1024 ** 3 }, { bytes: 8 * 1024 ** 3 + 1 }, { bytes: 1, daytime: false },
    { bytes: 18 * 1024 ** 3, inWindow: true }, { inWindow: true, game: true },
    { bytes: 18 * 1024 ** 3, largeNow: true }, { largeNow: true, game: true }]) {
    const input = { ...allowance, ...change };
    add("quickLocalAllowed", input, quickLocalAllowed(input));
  }
  const ids = ["other/flash-lite", "sample/large", "sample/mini", "sample/FLASH", "sample/flash-lite-tts", "sample/sub/קטן"];
  for (const want of [undefined, "", "mini", "sample/mini", "קטן", "missing", "א".repeat(81)]) {
    add("pickQuickModel", { provider: "sample", ids, want }, pickQuickModel("sample", ids, want));
  }
  for (const list of [[], ["sample/large", "sample/audio-mini"], ["sample/flash", "sample/flash-lite"]]) {
    add("pickQuickModel", { provider: "sample", ids: list }, pickQuickModel("sample", list));
  }
  for (const value of [null, false, 5, "שאלה", [], {}, { prompt: 1 }, { prompt: "" }, { prompt: "\uFEFF " },
    { prompt: "\u0000" }, { prompt: " שאלה \u0001\n\tתשובה\u0085 ", system: " \u0000הנחיה " },
    { prompt: "x", system: null }, { prompt: "x", system: "\t " }, { prompt: "x", maxTokens: 0 },
    { prompt: "x", maxTokens: 1.5 }, { prompt: "x", maxTokens: "2" }, { prompt: "x", maxTokens: 99999 },
    { prompt: "x", prefer: "GPU!" }, { prompt: "x", prefer: "Bad Name!" }, { prompt: "x", prefer: "ab\n" },
    { prompt: "x", prefer: "a" }, { prompt: "x", prefer: 7 }, { prompt: "x", schema }, { prompt: "x", schema: {} },
    { prompt: "x", schema: null }, { prompt: "x", schema: [1] }, { prompt: "x", think: "high" },
    { prompt: "x", think: "max" }, { prompt: "x", temperature: 3 }, { prompt: "x", timeoutSec: 5 },
    { prompt: "x", thinkTokens: 99_999 }, { prompt: "x", temperature: 0.9, timeoutSec: 300, thinkTokens: 4000 },
    { prompt: "x", temperature: "1" }, { prompt: "x", timeoutSec: 10.5 }, { prompt: "x", thinkTokens: "100" },
    { prompt: "x", device: "cpu", model: " דמה " }, { prompt: "x", device: "npu" },
    { prompt: "x", prefer: "cloud", device: "gpu" }, { prompt: "x", prefer: "sample", device: "gpu" },
    { prompt: "x", model: "m", prefer: "cloud" }, { prompt: "x", model: " " }, { prompt: "x", model: [] },
    { prompt: "x", prefer: "sample", model: "m" }, { prompt: "x", code: { folder: "fixture-folder", unattended: false } }]) {
    add("parseAsk", value, parseAsk(value));
  }
  for (const [key, count] of [["prompt", 120_001], ["system", 40_001], ["schema", 8001], ["model", 501]] as const) {
    const long = "א".repeat(count);
    add("parseAskRepeated", { key, count }, parseAsk({ prompt: "x", [key]: key === "schema" ? { d: long } : long }));
  }
  const raw = '{"prompt":"draft","schema":{"z":1e0,"10":"עשר","2":"שתיים","z":2.0,"01":-0},"prompt":"סופי"}';
  add("parseAskJson", raw, parseAsk(JSON.parse(raw)));
  for (const value of ["", "plain", "  שלום  ", " " + fence + 'JSON\r\n{"move":"שמאלה"}\r\n' + fence + " ",
    fence + "\n[1]\n" + fence, fence + "json" + fence, fence + "text\nשלום\n" + fence, fence + "json\n{}",
    "before\n" + fence + "json\n{}\n" + fence, fence.repeat(2), fence + "\uFEFF{}\uFEFF" + fence, fence + "jſon{}" + fence]) {
    add("jsonOnly", value, jsonOnly(value));
  }
  const code = { folder: "fixture-folder", unattended: false };
  const repeated = (count: number, prefer: string): AskInput[] => Array.from({ length: count }, () => ask(prefer));
  const scenarios: Scenario[] = [
    { name: "outside hours", asks: [ask(), ask("local")], replies: { [cloud]: { text: "<think>בדיקה</think>כן" } } },
    { name: "inside hours", local: true, asks: [ask(), ask("cloud")] },
    { name: "reasoning tags", asks: [ask()], replies: { [cloud]: { text: "<think>א\nב</think> ימין<think>ג</think> שמאל" } } },
    { name: "fallback", asks: [ask()], models: ["", cloud, cloud, next, "sample/last"], replies: { [cloud]: { error: "busy" }, [next]: { text: " \n " } } },
    { name: "no setup", asks: [ask("local"), ask("cloud")], noLocal: true, models: [] },
    { name: "no answer", asks: [ask("cloud")], models: [cloud], replies: { [cloud]: { error: "busy" } } },
    { name: "run timeout", asks: [ask()], timeout: 30, replies: { [cloud]: { delay: 200 } } },
    { name: "local schema", local: true, asks: [ask("local", { schema })], replies: { [gpu]: { args: { move: "שמאלה" } } } },
    { name: "cloud schema", asks: [ask("cloud", { schema, system: "שחק." })], replies: { [cloud]: { text: "rationale</think> " + fence + 'json\n{"move":"ימינה"}\n' + fence } } },
    { name: "thinking and temperature", local: true, asks: [ask("local", { think: "low", thinkTokens: 6000, temperature: 0.9 }), ask("local", { think: "high" }), ask("cloud", { think: "high" })] },
    { name: "thinking timeout", local: true, timeout: 20, thinkTimeout: 1000, asks: [ask("local", { think: "high" }), ask("local")], replies: { [gpu]: { delay: 100 } } },
    { name: "device and model", local: true, asks: [ask("auto", { device: "cpu", model: "other" }), ask("auto", { model: "missing" }), ask("auto", { model: "large" }), ask()] },
    { name: "named counts", named: true, asks: [ask("sample", { schema }), ask("sample", { think: "low" }), ask("sample"), ask("other", { model: "קטן" })], newDay: true },
    { name: "named unwired", asks: [ask("sample")] },
    { name: "phone loaded GPU", asks: [ask("phone")], phone: { game: false, cpu: { loaded: false, allowedToLoad: false }, gpu: { loaded: true } } },
    { name: "phone by day", asks: [ask("phone")], phone: { game: false, cpu: { loaded: false, allowedToLoad: false } } },
    { name: "phone game", asks: [ask("phone")], phone: { game: true, cpu: { loaded: true, allowedToLoad: true } } },
    { name: "phone fallback", asks: [ask("phone")], phone: { game: false, cpu: { loaded: true, allowedToLoad: true } }, replies: { [cpu]: { error: "busy" } } },
    { name: "phone quota", asks: [ask("phone")], quotaOut: { [cloud]: "sample" } },
    { name: "phone quotas out", asks: [ask("phone")], models: [cloud], quotaOut: { [cloud]: "sample" } },
    { name: "named code blocked", named: true, asks: ["gemini", "ghostcli", "freecloud", "fc-groq"].map((p) => ask(p, { code })) },
    { name: "named safe code", named: true, asks: [ask("codex", { code }), ask("gemini")] },
    { name: "named code denied", named: true, consent: false, asks: [ask("gemini", { code })] },
    { name: "named code permitted", named: true, consent: true, asks: [ask("gemini", { code }), ask("gemini")] },
    { name: "cloud code skip", asks: [ask("cloud", { code }), ask("phone", { code })], models: ["freecloud/dummy", next] },
    { name: "cloud code withheld", asks: [ask("cloud", { code })], models: ["freecloud/dummy"] },
    { name: "cloud slots", parallel: true, asks: repeated(6, "cloud"), replies: { [cloud]: { delay: 70 } } },
    { name: "local slot and queue", parallel: true, local: true, asks: repeated(3, "local"), timeout: 220, replies: { [gpu]: { delay: 100 } } },
    { name: "two local slots", parallel: true, local: true, asks: repeated(5, "local"), slots: 2, replies: { [gpu]: { delay: 70 } } },
    { name: "queue timeout", parallel: true, local: true, asks: repeated(2, "local"), queueTimeout: 40, replies: { [gpu]: { delay: 160 } } },
    { name: "empty quota", asks: [], newDay: true },
  ];
  for (const scenario of scenarios) add("QuickAsk", scenario, await run(scenario));
  return cases;
}

test("quick-ask-2 identity fixture", async () => {
  const cases = await buildCases();
  const lines = cases.map((value) => JSON.stringify(value));
  assert.ok(lines.every((line) => line.length <= 2000), "each fixture line is at most 2000 characters");
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("quick_ask_2", cases);
  assert.deepEqual(readGolden("quick_ask_2").map((value: unknown) => JSON.stringify(value)), lines);
});
