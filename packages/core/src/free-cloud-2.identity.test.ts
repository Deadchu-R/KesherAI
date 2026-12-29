/**
 * KS-05 (docs/rust-cards/R18-free-cloud-2.md): what the free cloud pool and its providers do, for the Rust port
 * (apps/kesherd/crates/kesher-core/tests/free_cloud_2.rs). Scripted connections only: made-up data, no network.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { FREE_POOL_PROVIDER, FreeCloudPool, FreeCloudPoolProvider, freeCloudFactory, FreeOnlyProvider, isFreeCloudModel, type FreeCloudSettings } from "./free-cloud.js";
import { setPrivacyGuard } from "./privacy-guard.js";

const T0 = Date.UTC(2026, 11, 28, 12, 0, 0);
const KEY = "example-key-000000";
const ALL = ["fc-groq", "fc-openrouter", "fc-cloudflare", "fc-mistral", "fc-zhipu"];
type Obj = Record<string, unknown>;

interface Answer {
  text?: string;
  usage?: { inputTokens?: number; outputTokens?: number };
  /** Text handed out before the answer or the failure. */
  show?: string;
  error?: { message: string; status?: number; rateHeaders?: Record<string, string> };
  /** The user stops while this call runs. */
  stop?: boolean;
}

interface Step {
  do: "turn" | "test" | "look" | "later" | "settings" | "stop";
  use?: "pick" | "chat" | "background";
  id?: string;
  ms?: number;
  set?: Partial<FreeCloudSettings>;
  script?: Answer[];
}

const settings = (more: Partial<FreeCloudSettings> = {}): FreeCloudSettings => ({ order: ["fc-groq", "fc-openrouter", "fc-zhipu"], disabled: [], chatFallback: true, backgroundFallback: false, models: {}, ...more });
const ok = (text = "ok"): Answer => ({ text, usage: { inputTokens: 20, outputTokens: 4 } });
const fail = (message: string, status?: number, rateHeaders?: Record<string, string>): Answer => ({ error: { message, ...(status ? { status } : {}), ...(rateHeaders ? { rateHeaders } : {}) } });
const limited = fail("rate limit reached", 429, { "retry-after": "30" });
const turn = (script: Answer[], use: Step["use"] = "chat"): Step => ({ do: "turn", use, script });
const look: Step = { do: "look" };
const later = (ms: number): Step => ({ do: "later", ms });
const probe = (id: string, script: Answer[] = []): Step => ({ do: "test", id, script });

const MESSAGES = [
  { role: "user" as const, content: "My mail is dana@made-up.co.il" },
  { role: "assistant" as const, content: "", toolCalls: [{ id: "t1", name: "read_file", arguments: { path: "a.txt" } }] },
  { role: "tool" as const, content: "הסיסמה: password = hunter2hunter2", toolCallId: "t1" },
];
const TOOLS = [{ name: "read_file", description: "Reads.", inputSchema: { type: "object" } }];

async function scenario(name: string, keys: string[], mode: string, saved: unknown, steps: Step[]): Promise<Obj> {
  let now = T0;
  let conf = settings();
  let stored: unknown = saved;
  let script: Answer[] = [];
  let calls: unknown[] = [];
  let stop = new AbortController();
  const provider = (id: string) => ({
    async chatWithTools(req: { providerModelId: string; messages: unknown[]; tools: unknown[]; maxTokens?: number }, _s?: AbortSignal, onText?: (t: string) => void) {
      calls.push({ id, model: req.providerModelId, messages: req.messages, tools: req.tools.length, maxTokens: req.maxTokens ?? null });
      const a = script.shift() ?? fail("nothing scripted");
      if (a.show) onText?.(a.show);
      if (a.stop) stop.abort();
      if (a.error) throw Object.assign(new Error(a.error.message), a.error);
      return { text: a.text ?? "", toolCalls: [], ...(a.usage ? { usage: a.usage } : {}) };
    },
  });
  const registry = {
    list: () => keys.map((id) => ({ config: { id, apiKey: KEY } })),
    get: (id: string) => (keys.includes(id) ? provider(id) : undefined),
  };
  setPrivacyGuard(() => ({ mode: mode as never, neverSend: [] }));
  const pool = new FreeCloudPool({ registry: registry as never, settings: () => conf, now: () => now, store: { load: () => structuredClone(stored) as never, save: (s) => void (stored = structuredClone(s)) } });
  const out: unknown[] = [];
  for (const step of steps) {
    script = [...(step.script ?? [])];
    calls = [];
    let shown = "";
    let result: unknown = null;
    try {
      if (step.do === "turn") result = await pool.turn(step.use!)({ messages: MESSAGES, tools: TOOLS }, stop.signal, (t) => void (shown += t));
      else if (step.do === "test") result = await pool.test(step.id!);
      else if (step.do === "later") now += step.ms!;
      else if (step.do === "settings") conf = { ...conf, ...step.set };
      else if (step.do === "stop") stop = step.ms ? (stop.abort(), stop) : new AbortController();
    } catch (e) {
      const err = e as Error & { retryInMs?: number };
      result = { error: err.message, unavailable: err.name === "FreeCloudUnavailable", retryInMs: err.retryInMs ?? null };
    }
    out.push({ result, shown, calls, status: pool.status(), candidates: [pool.candidates("pick"), pool.candidates("chat"), pool.candidates("background")], stored });
  }
  setPrivacyGuard(undefined);
  return { fn: "pool", name, in: { now: T0, keys, mode, saved, settings: settings(), steps }, out };
}

async function poolCases(): Promise<Obj[]> {
  const three = ["fc-groq", "fc-openrouter", "fc-zhipu"];
  return [
    await scenario("order, limits and pauses", three, "ask", {}, [
      look, turn([ok()]), turn([], "background"), turn([ok()], "pick"), turn([limited, ok()]), turn([ok()]), turn([fail(`bad key ${KEY}`, 401), ok()]), later(31_000), turn([ok()]),
      turn([limited, limited]), turn([]), later(2 * 3_600_000), turn([fail("requests per day", 429), ok()]), look, later(24 * 3_600_000),
      turn([fail("boom", 500), ok()]), turn([fail("boom → 500 again"), ok()]), turn([fail("no → 401"), ok()]), turn([ok()]),
    ]),
    await scenario("refusals that are not retried", three, "ask", {}, [
      turn([fail("pay", 402), fail("bad request", 400), fail("limit: 0", 429)]), look, later(3_600_000), turn([fail("This operation was aborted")]), turn([ok()]),
      turn([{ show: "half", ...fail("cut", 500) }]), turn([{ show: "Hi", ...ok("Hi") }]), turn([{ ...fail("torn down"), stop: true }, ok()]), turn([ok()]), { do: "stop" },
      turn([fail("x".repeat(400)), fail("שגיאה ".repeat(60)), fail(`Bearer ${"a".repeat(20)} ${KEY}`)]),
    ]),
    await scenario("models that cost money, and what is switched off", three, "ask", {}, [
      { do: "settings", set: { models: { "fc-groq": "example-model", "fc-openrouter": "example/paid-model" }, disabled: ["fc-zhipu"] } },
      turn([fail("down", 500)]), look,
      probe("fc-groq", [ok()]), probe("fc-groq", [limited]), probe("fc-openrouter"), probe("fc-zhipu", [fail("down", 500)]), probe("fc-mistral"), probe("none"), probe("fc-groq"),
      { do: "settings", set: { chatFallback: false, backgroundFallback: true, disabled: three, models: {} } }, turn([]), turn([], "background"), turn([], "pick"),
      { do: "settings", set: { order: ["fc-zhipu", "nothing", "fc-zhipu", "fc-groq"], disabled: [] } }, later(3_600_000), turn([ok()], "background"),
    ]),
    await scenario("nothing set up", [], "ask", {}, [turn([], "pick"), probe("fc-groq"), look]),
    await scenario("counts kept from before a restart", ALL, "ask",
      { "fc-groq": { day: "2026-12-28", dayUsed: 1000, dayTokens: 5, blockedUntil: 0 }, "fc-openrouter": { day: "2026-12-28", dayUsed: 3, dayTokens: 0, blockedUntil: T0 + 90_000 } },
      [look, { do: "settings", set: { order: ALL } }, turn([ok()]), probe("fc-groq"), probe("fc-openrouter")]),
    await scenario("a service that may train is given the hidden form", ["fc-openrouter", "fc-mistral", "fc-groq"], "ask", {}, [
      turn([ok()]), { do: "settings", set: { order: ["fc-mistral"] } }, turn([ok()]),
    ]),
    await scenario("privacy set to never send to services that may train", ["fc-openrouter", "fc-mistral", "fc-groq"], "block-training-providers", {}, [
      { do: "settings", set: { order: ["fc-mistral", "fc-openrouter", "fc-groq"] } }, turn([ok()]),
    ]),
  ];
}

async function providerCases(): Promise<Obj[]> {
  const out: Obj[] = [];
  const tried = async (fn: () => unknown) => {
    try {
      return { ok: (await fn()) ?? null };
    } catch (e) {
      return { error: (e as Error).message };
    }
  };
  for (const id of ["freecloud/auto", "fc-groq/x", "fc-nothing/x", "openrouter/a:free", "freecloud", "", "/fc-groq", "מודל/x"]) out.push({ fn: "isFree", in: { id }, out: isFreeCloudModel(id) });
  const config = (id: string, more: Obj = {}) => ({ id, type: "free-cloud", baseUrl: "https://api.example.com/v1/", apiKey: KEY, ...more });
  for (const c of [config("fc-groq"), config("fc-groq", { name: "Mine" }), config("other"), config("fc-groq", { baseUrl: "" })]) {
    out.push({ fn: "create", in: c, out: await tried(() => { const p = freeCloudFactory.create(c as never) as FreeOnlyProvider; return { id: p.id, name: p.name, location: p.location, capabilities: p.capabilities }; }) });
  }
  out.push({ fn: "factory", in: {}, out: { type: freeCloudFactory.type, displayName: freeCloudFactory.displayName, categories: freeCloudFactory.categories, pool: FREE_POOL_PROVIDER } });
  const realFetch = globalThis.fetch;
  const lists: Array<[string, number, string]> = [
    ["fc-openrouter", 200, JSON.stringify({ data: [{ id: "a/b:free", pricing: { prompt: "0", completion: "0" } }, { id: "c/d", pricing: { prompt: "1", completion: "1" } }, { id: "e/f:free", pricing: { prompt: "0.1" } }, { id: "openrouter/free" }] })],
    ["fc-cloudflare", 200, JSON.stringify({ result: [{ id: "u", name: "@cf/meta/llama" }] })],
    ["fc-groq", 401, `bad key ${KEY}`],
  ];
  for (const [id, status, body] of lists) {
    const sent: unknown[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      sent.push({ url: String(url), authorization: new Headers(init?.headers).get("authorization") });
      return new Response(body, { status, statusText: "" });
    }) as typeof fetch;
    const p = new FreeOnlyProvider(config(id) as never);
    const listed = await tried(() => p.listModels());
    const healthy = await p.checkHealth();
    (p as unknown as { inner: unknown }).inner = { chatWithTools: async () => ({ text: "ok", toolCalls: [] }) };
    const calls = [];
    for (const model of ["a/b:free", "c/d", "e/f:free", "some/paid", "openrouter/free"]) calls.push({ model, ...(await tried(async () => (await p.chatWithTools({ providerModelId: model, messages: [], tools: [] })).text)) });
    (p as unknown as { inner: unknown }).inner = { chatWithTools: async () => { throw new Error(`echo ${KEY} and Bearer ${"z".repeat(16)}`); } };
    calls.push({ model: "openrouter/free", ...(await tried(() => p.chatWithTools({ providerModelId: "openrouter/free", messages: [], tools: [] }))) });
    out.push({ fn: "provider", in: { id, status, body }, out: { sent: sent[0], listed, healthy, calls } });
  }
  globalThis.fetch = realFetch;
  for (const [keys, disabled] of [[[], []], [["fc-groq"], []], [["fc-groq"], ["fc-groq"]]] as const) {
    const registry = { list: () => keys.map((id) => ({ config: { id, apiKey: KEY } })), get: (id: string) => ((keys as readonly string[]).includes(id) ? { chatWithTools: async () => ({ text: "hello", toolCalls: [], usage: { inputTokens: 1, outputTokens: 2 } }) } : undefined) };
    const pool = new FreeCloudPool({ registry: registry as never, settings: () => settings({ disabled: [...disabled] }), now: () => T0 });
    const p = new FreeCloudPoolProvider(pool);
    const healthy = await p.checkHealth();
    const models = await p.listModels();
    const events = await tried(async () => {
      const all = [];
      for await (const e of p.chat({ providerModelId: "auto", messages: [{ role: "user", content: "hi" }] })) all.push(e);
      return all;
    });
    out.push({ fn: "poolProvider", in: { keys, disabled, now: T0 }, out: { id: p.id, name: p.name, healthy, models, events } });
  }
  return out;
}

test("free-cloud pool and providers: the recording for the Rust port is what the TypeScript does", async () => {
  const made = [...(await poolCases()), ...(await providerCases())];
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("free_cloud_2", made);
  assert.deepEqual(readGolden("free_cloud_2").map((c) => JSON.stringify(c)), made.map((c) => JSON.stringify(c)));
});
