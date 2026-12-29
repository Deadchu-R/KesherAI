/**
 * KS3.1 (docs/RUST_TASKS.md): a recording of what the model connections send to a service, what they make of its answers
 * and when they hold back, as the TypeScript does it today. One scripted server on this computer stands for every
 * service (made-up and public host names are sent to it; any other address is refused), with made-up keys and a clock of
 * the recording's own; no model, program or network.
 *
 * Writes `provider-calls.jsonl`; `packages/core/src/providers.scenarios.test.ts` holds it to the TypeScript. One line per
 * part: `openai` (OpenAI-style services), `anthropic`, `listing` (the registry's model list and its gate), `limits` (the
 * pure rules), `pool` (the free cloud helpers), `usage` (the free daily count and Claude's usage check).
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/provider-calls.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - Connections: HTTP (with redirects handled by hand), the clock, timers for deadlines and retries, new tool-call ids,
 *   the engine gate, the business-mode policy, the usage and telemetry hooks.
 * - Free cloud: the settings, the stored day counts (load, save), the registry's keys, the clock, the date in Los
 *   Angeles, random backoff, the privacy guard.
 * - Claude's usage: its quota file, settings files, finding Claude Code, its sign-in check, one headless run, the clock.
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ClaudeUsageWatch, EVERY_MS, MIN_GAP_MS, probeArgs } from "../../../packages/core/src/claude-usage.js";
import { classifyProviderError, CircuitBreaker, type FreeCloudSettings, FreeCloudPool, FreeOnlyProvider, parseDuration, RateLimiter, redact, retryAfterMs, nextPtMidnight } from "../../../packages/core/src/free-cloud.js";
import { fetchFreeUsage } from "../../../packages/core/src/openrouter-free.js";
import {
  AnthropicProvider, cooldownFrom, isQuotaError, isRateLimitError, keyRefusals, limitBackoffMs, ModelSwitchGuard, OpenAICompatibleProvider, type ProviderConfig,
  ProviderRegistry, openAICompatibleFactory, sameService, siteOf,
} from "../../../packages/providers/src/index.js";
import { writeGolden } from "../golden.mjs";

process.env.TZ = "UTC";
type Obj = Record<string, unknown>;
const T0 = Date.UTC(2026, 11, 28, 12, 0, 0);
const KEY = "example-key-000000";

let now = T0;
Date.now = () => now;
// The backoff when a service names no wait has a random part: the recording takes the shortest.
Math.random = () => 0;

interface Answer {
  status?: number;
  headers?: Record<string, string>;
  json?: unknown;
  /** A stream: one `data:` event each. */
  sse?: unknown[];
  text?: string;
}
let answers: Answer[] = [];
let seen: Obj[] = [];
/** Set where a chat reads the model list by itself first: that read is answered aside, outside the script. */
let listAside = false;
/** Headers every HTTP client adds by itself. */
const PLAIN = new Set(["host", "connection", "accept", "accept-language", "accept-encoding", "sec-fetch-mode", "content-length"]);

const body = async (req: IncomingMessage) => {
  let text = "";
  for await (const c of req) text += String(c);
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
};
const server = createServer((req, res) => {
  void body(req).then((sent) => {
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k, v]) => !PLAIN.has(k) && !(k === "user-agent" && !String(v).startsWith("KesherAI"))));
    if (headers["http-referer"]) headers["http-referer"] = "<the project's page>";
    const host = String(req.headers["x-test-host"]);
    delete headers["x-test-host"];
    seen.push({ method: req.method, url: `${host}${req.url}`, headers, ...(sent === undefined ? {} : { body: sent }) });
    const aside = listAside && req.method === "GET" && req.url!.endsWith("/models");
    const a: Answer = aside ? { json: { data: [] } } : answers.shift() ?? { status: 404, text: "nothing scripted" };
    res.writeHead(a.status ?? 200, { "content-type": a.sse ? "text/event-stream" : "application/json", ...a.headers });
    if (a.sse) res.end(a.sse.map((e) => `data: ${typeof e === "string" ? e : JSON.stringify(e)}\n\n`).join(""));
    else res.end(a.text ?? JSON.stringify(a.json ?? {}));
  });
});

const realFetch = globalThis.fetch;
/** Hosts the recording may name; every one is answered by the scripted server. */
const HOSTS = /(^|\.)(example\.com|example\.net|opencode\.ai|openrouter\.ai|groq\.com)$/;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (!HOSTS.test(url.hostname)) throw new TypeError("fetch failed");
  const headers = new Headers(init?.headers);
  headers.set("x-test-host", `${url.protocol}//${url.host}`);
  return realFetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${url.pathname}${url.search}`, { ...init, headers });
}) as typeof fetch;

/** A tool call the app named itself has a random id: the recording names it. */
const masked = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(masked);
  if (typeof v !== "object" || v === null) return v;
  const o = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, masked(x)])) as Obj;
  if (typeof o.id === "string" && typeof o.name === "string" && "arguments" in o && !/^(t\d+|text_call_\d+)$/.test(o.id)) o.id = "<new id>";
  return o;
};

/** One exchange: what was scripted, what was sent, what came back. */
async function exchange(cases: Obj[], why: string, script: Answer[], act: () => Promise<unknown>): Promise<void> {
  answers = [...script];
  seen = [];
  let out: Obj;
  try {
    out = { result: (await act()) ?? null };
  } catch (e) {
    const err = e as { message: string; status?: number; rateHeaders?: unknown };
    out = { error: err.message, ...(err.status ? { status: err.status } : {}), ...(err.rateHeaders ? { rateHeaders: err.rateHeaders } : {}) };
  }
  cases.push({ why, script, sent: seen, ...out });
}
const all = async <T>(s: AsyncIterable<T>): Promise<T[]> => {
  const out: T[] = [];
  for await (const e of s) out.push(e);
  return out;
};

const config = (id: string, baseUrl: string, more: Partial<ProviderConfig> = {}): ProviderConfig => ({ id, type: "openai-compatible", baseUrl, apiKey: KEY, ...more }) as ProviderConfig;
const delta = (d: Obj, finish?: string) => ({ choices: [{ delta: d, ...(finish ? { finish_reason: finish } : {}) }] });
const usage = { usage: { prompt_tokens: 100, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 40 } } };
const TOOL = [{ name: "read_example", description: "Reads the example.", inputSchema: { type: "object", properties: { n: { type: "number" } } } }, { name: "a_first", description: "Sorted first.", inputSchema: { type: "object" } }];
const messages = [{ role: "system" as const, content: "Be short." }, { role: "user" as const, content: "Hello" }];

async function openai(): Promise<Obj> {
  const cases: Obj[] = [];
  const p = new OpenAICompatibleProvider(config("example", "https://api.example.com/v1/", { apiKey: ` ${KEY}\n`, options: { headers: { Authorization: "", "x-team": "example" } } }));
  const facts = (x: OpenAICompatibleProvider) => ({ id: x.id, location: x.location });
  const run = (why: string, script: Answer[], act: () => Promise<unknown>) => exchange(cases, why, script, act);
  await run("the model list", [{ json: { data: [{ id: "example-chat", owned_by: "maker" }, { id: "example-embed" }] } }], () => p.listModels());
  await run("healthy: the list, then a probe of the key", [{ json: { data: [] } }, { status: 400, json: {} }], () => p.checkHealth());
  await run("the probe's key is refused", [{ json: { data: [] } }, { status: 401, json: {} }], async () => [await p.checkHealth(), keyRefusals.get("example") ?? null]);
  await run("the service is down", [{ status: 500 }], () => p.checkHealth());
  await run("embeddings, out of order", [{ json: { data: [{ index: 1, embedding: [2] }, { index: 0, embedding: [1] }] } }], () => p.embed({ providerModelId: "example-embed", input: ["a", "b"] }));
  await run("too few embeddings", [{ json: { data: [] } }], () => p.embed({ providerModelId: "example-embed", input: ["a"] }));
  await run("a streamed answer", [{ sse: [delta({ reasoning_content: "hm" }), delta({ content: "Hi" }), delta({ content: " <think>no</think>there" }), usage, "[DONE]"] }], () => all(p.chat({ providerModelId: "example-chat", messages, temperature: 0.5, maxTokens: 50 })));
  const thought: Answer = { sse: [delta({ reasoning: "hm" }, "length"), "[DONE]"] };
  await run("cut off while thinking: asked once more with less of it", [thought, thought], () => all(p.chat({ providerModelId: "example-chat", messages })));
  await run("tools, sorted, and a call in pieces", [{ sse: [delta({ content: "Looking." }), delta({ tool_calls: [{ index: 0, id: "t1", function: { name: "read_example", arguments: '{"n":' } }] }), delta({ tool_calls: [{ index: 0, function: { arguments: "1}" } }] }), usage, "[DONE]"] }], () => p.chatWithTools({ providerModelId: "example-chat", messages, tools: TOOL, maxTokens: 100 }));
  await run("a call written as text", [{ sse: [delta({ content: '<tool_call>{"name":"read_example","arguments":{"n":2}}</tool_call>' }), "[DONE]"] }], () => p.chatWithTools({ providerModelId: "example-chat", messages, tools: TOOL }));
  await run("an error inside the stream", [{ sse: [{ error: { message: "made-up fault" } }] }], () => p.chatWithTools({ providerModelId: "example-chat", messages, tools: [] }));
  await run("a refused reasoning setting is left out and asked again", [{ status: 400, json: { error: "reasoning_effort is not supported" } }, { sse: [delta({ content: "ok" }), "[DONE]"] }], () => p.chatWithTools({ providerModelId: "example-chat", messages, tools: [], thinking: "high" }));
  await run("a model that cannot see: asked again without the picture", [{ status: 400, json: { error: "image input is not supported" } }, { sse: [delta({ content: "ok" }), "[DONE]"] }], () => p.chatWithTools({ providerModelId: "example-chat", messages: [{ role: "user", content: "See", images: [{ mimeType: "image/png", data: "AAAA" }] }] as never, tools: [] }));
  await run("429 with its limits", [{ status: 429, headers: { "retry-after": "7", "x-ratelimit-remaining-requests": "0", "x-other": "no" }, json: { error: "too many requests" } }], () => p.chatWithTools({ providerModelId: "example-chat", messages, tools: [] }));
  await run("401: the key is refused", [{ status: 401, json: { error: "bad key" } }], () => p.chatWithTools({ providerModelId: "example-chat", messages, tools: [] }));
  await run("the refusal is remembered until an answer", [{ sse: [delta({ content: "ok" }), "[DONE]"] }], async () => {
    const before = keyRefusals.get("example") ?? null;
    await p.chatWithTools({ providerModelId: "example-chat", messages, tools: [] });
    return { before, after: keyRefusals.get("example") ?? null };
  });
  const moved = (status: number, to: string): Answer[] => [{ status, headers: { location: to } }, { json: { data: [] } }];
  await run("redirect, same host: the key goes on", moved(302, "/v2/models"), () => p.listModels());
  await run("redirect 307 to a sister host: the key goes on", moved(307, "https://eu.example.com/v1/models"), () => p.listModels());
  await run("redirect 302 to a sister host: no key", moved(302, "https://eu.example.com/v1/models"), () => p.listModels());
  await run("redirect to another site: no key", moved(307, "https://api.example.net/v1/models"), () => p.listModels());
  const go = new OpenAICompatibleProvider(config("go", "https://opencode.ai/zen/v1"));
  listAside = true;
  await run("a service that wants a conversation id", [{ sse: [delta({ content: "ok" }), "[DONE]"] }, { sse: [delta({ content: "ok" }), "[DONE]"] }], async () => {
    await go.chatWithTools({ providerModelId: "example-chat", messages, tools: [] });
    await go.chatWithTools({ providerModelId: "example-chat", messages: [...messages, { role: "assistant", content: "Hi" }, { role: "user", content: "More" }], tools: [] });
  });
  listAside = false;
  const router = new OpenAICompatibleProvider(config("router", "https://openrouter.ai/api/v1"));
  await run("a service that asks apps to name themselves", [{ json: { data: [] } }], () => router.listModels());
  const llama = new OpenAICompatibleProvider(config("llama", "https://api.example.com/llama/v1", { apiKey: undefined, options: { llamaCpp: { slots: () => 3, parallelChats: () => 1 } } }));
  await run("a llama.cpp server: its own fields", [{ sse: [delta({ content: "ok" }), "[DONE]"] }, { sse: [delta({ content: '{"n":3}' }), "[DONE]"] }], async () => [
    await llama.chatWithTools({ providerModelId: "example-nemotron", messages, tools: TOOL, thinking: "off", slotKind: "main", topK: 5 }),
    await llama.chatWithTools({ providerModelId: "example-nemotron", messages, tools: TOOL, jsonSchema: { name: "read_example", schema: { type: "object" } } }),
  ]);
  const places = ["https://api.example.com/v1", "http://192.168.7.20:1234/v1", "http://localhost:8080/v1"].map((u) => ({ baseUrl: u, ...facts(new OpenAICompatibleProvider(config("x", u))) }));
  return { part: "openai", places, cases };
}

const start = { type: "message_start", message: { usage: { input_tokens: 10, cache_read_input_tokens: 4, cache_creation_input_tokens: 2 } } };
const said = (text: string) => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
const end = { type: "message_delta", usage: { output_tokens: 3 } };
const ok = (text: string): Answer => ({ sse: [start, said(text), end] });

async function anthropic(): Promise<Obj> {
  const cases: Obj[] = [];
  const make = (options: Obj = {}) => new AnthropicProvider({ id: "claude", type: "anthropic", apiKey: KEY, baseUrl: "https://api.example.com/v1", options } as ProviderConfig);
  const p = make();
  const run = (why: string, script: Answer[], act: () => Promise<unknown>) => exchange(cases, why, script, act);
  await run("the model list", [{ json: { data: [{ id: "example-model", display_name: "Example" }] } }], () => p.listModels());
  await run("healthy", [{ json: { data: [] } }], () => p.checkHealth());
  await run("not healthy", [{ status: 401 }], () => p.checkHealth());
  await run("a streamed answer", [ok("Hi")], () => all(p.chat({ providerModelId: "example-model", messages, temperature: 0.5 })));
  await run("an error inside the stream", [{ sse: [start, { type: "error", error: { message: "overloaded" } }] }], () => all(p.chat({ providerModelId: "example-model", messages })));
  await run("tools and a call in pieces", [{ sse: [start, said("Looking."), { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t1", name: "read_example" } }, { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"n":1}' } }, end] }], () => p.chatWithTools({ providerModelId: "example-model", messages, tools: TOOL }));
  await run("no prompt cache when switched off", [ok("ok")], () => make({ promptCache: false, defaultMaxTokens: 100 }).chatWithTools({ providerModelId: "example-model", messages, tools: TOOL }));
  const long = [{ role: "user" as const, content: "example words ".repeat(60_000) }];
  await run("a long request is counted first; a refused key stops it", [{ status: 401 }], () => p.chatWithTools({ providerModelId: "example-model", messages: long, tools: [] }).catch((e: Error) => e.message));
  for (const c of cases.slice(-1)) for (const s of c.sent as Obj[]) s.body = "<the long request>";
  await run("429 with no fallback", [{ status: 429, headers: { "retry-after": "60" }, json: {} }], () => p.chatWithTools({ providerModelId: "example-model", messages, tools: [] }));
  const two = make({ fallbackModels: "example-small, " });
  const ask = () => two.chatWithTools({ providerModelId: "example-model", messages, tools: [] });
  await run("out of quota: the next model answers", [{ status: 429, headers: { "retry-after": "60" }, json: {} }, ok("small")], ask);
  await run("the first one still rests", [ok("small")], ask);
  now += 61_000;
  await run("after the rest, the asked one again", [ok("back")], ask);
  await run("a bad request does not switch", [{ status: 400, json: { error: "bad request" } }], ask);
  now = T0;
  return { part: "anthropic", cases };
}

async function listing(): Promise<Obj> {
  const cases: Obj[] = [];
  const registry = new ProviderRegistry();
  registry.registerFactory(openAICompatibleFactory);
  registry.add(config("cloud", "https://api.example.com/v1"));
  registry.add(config("server", "https://lan.example.com/v1", { location: "server" }));
  const gated: string[] = [];
  registry.setGate({ before: async (id) => void gated.push(`before ${id}`), after: (id) => void gated.push(`after ${id}`) });
  const models = (id: string): Answer => ({ json: { data: [{ id }] } });
  const run = (why: string, script: Answer[], act: () => Promise<unknown>) => exchange(cases, why, script, act);
  // One after the other on the wire is not promised: each service here answers alike, and the sent list is sorted.
  const list = async (o: Parameters<ProviderRegistry["listAllModels"]>[1] = {}) => {
    const r = await registry.listAllModels(5000, o);
    seen.sort((a, b) => String(a.url).localeCompare(String(b.url)));
    return r;
  };
  await run("both asked", [models("example-a"), models("example-a")], () => list());
  await run("a server's list is kept for a while; a cloud one is asked", [models("example-b")], () => list());
  now += 11 * 60_000;
  await run("one fails: its last list stays, with the error", [{ status: 500 }, { status: 500 }], () => list());
  registry.setAway("server", "Asleep");
  await run("a computer that sleeps is not asked; a turned-off one is left out", [], () => list({ disabledProviderIds: ["cloud"] }));
  registry.setAway("server", undefined);
  registry.setPolicy((id) => id !== "cloud");
  await run("business mode", [], async () => ({ permitted: [registry.permitted("cloud"), registry.permitted("server")], resolve: ["cloud/x", "none/x", "server/x"].map((m) => { try { return registry.resolve(m).providerModelId; } catch (e) { return (e as Error).message; } }) }));
  registry.setPolicy(undefined);
  registry.add(config("local", "https://pc.example.com/v1", { location: "local" }));
  await run("a local model goes through the gate", [ok("unused")], async () => {
    answers = [{ sse: [delta({ content: "ok" }), "[DONE]"] }];
    await registry.get("local")!.chatWithTools!({ providerModelId: "m", messages, tools: [] });
    return gated;
  });
  const bad: Obj[] = [];
  for (const c of [config("a b", "https://api.example.com"), { id: "x", type: "none" } as ProviderConfig]) {
    try {
      registry.add(c);
    } catch (e) {
      bad.push({ id: c.id, refused: (e as Error).message });
    }
  }
  now = T0;
  return { part: "listing", cases, bad };
}

function limits(): Obj {
  const hdr = (h: Record<string, string>) => h;
  const errors: Array<[number | undefined, Record<string, string>, string]> = [
    [undefined, {}, "Stopped."], [401, {}, "no"], [403, {}, "no"], [400, {}, "bad"], [402, {}, "pay"], [429, {}, "limit: 0"], [429, hdr({ "retry-after": "12" }), "slow down"],
    [429, {}, "requests per day exceeded"], [429, hdr({ "x-ratelimit-reset-requests": "1m30s", "x-ratelimit-reset-tokens": "2s" }), "x"], [429, {}, "try again in 2.5s"],
    [429, {}, "try again after Mon, 28 Dec 2026 12:05:00 GMT."], [429, hdr({ "x-ratelimit-reset": String(T0 / 1000 + 90) }), "x"], [503, hdr({ "retry-after": "5" }), "model overloaded"], [503, {}, "down"], [500, {}, "boom"],
  ];
  const limiter = new RateLimiter({ rpm: 2, rpd: 3 });
  const trace: Obj[] = [];
  const at = (s: number, act: string) => {
    const t = T0 + s * 1000;
    let out: unknown = null;
    if (act === "note") limiter.note(t);
    else if (act === "rejected") out = limiter.rejected({}, "x", t);
    else if (act === "rejected with a wait") out = limiter.rejected({ "retry-after": "0" }, "x", t);
    else if (act === "success") limiter.success();
    else if (act === "tokens") limiter.addTokens(10.9, t);
    trace.push({ s, act, out, check: limiter.check(t), usage: limiter.usage(t), tokens: limiter.tokens(t) });
  };
  for (const [s, act] of [[0, "note"], [1, "note"], [2, "check"], [61, "note"], [62, "tokens"], [200, "check"], [43_200, "check"], [43_201, "rejected"], [43_300, "rejected"], [43_400, "success"], [44_000, "rejected"], [50_000, "rejected with a wait"]] as const) at(s, act);
  const kept = limiter.snapshot();
  const again = new RateLimiter({ rpm: 0, rpd: 0 });
  again.restore(kept, T0 + 50_001_000);
  const breaker = new CircuitBreaker();
  const opens = [1, 2, 3].map(() => (breaker.failure(T0), { allow: breaker.allow(T0), until: breaker.until(T0) }));
  breaker.success();
  breaker.failure(T0, true);
  let cooling = T0;
  const guard = new ModelSwitchGuard(["b", "c"], () => cooling);
  const picks = [guard.pick("a"), guard.pick("a", ["a"])];
  guard.block("a", 1000);
  picks.push(guard.pick("a"), guard.pick("c"));
  cooling += 1000;
  picks.push(guard.pick("a"));
  return {
    part: "limits",
    now: T0,
    errors: errors.map(([status, headers, message]) => ({ status: status ?? null, headers, message, class: classifyProviderError(status, headers, message, T0), wait: retryAfterMs(headers, message, T0) ?? null })),
    durations: ["5", "1.5", "2m59.56s", "1h", "300ms", "soon", ""].map((d) => ({ text: d, ms: parseDuration(d) ?? null })),
    nextPtMidnight: [T0, Date.UTC(2026, 6, 1, 3)].map((t) => ({ from: t, at: nextPtMidnight(t) })),
    limiter: { trace, kept, restored: again.snapshot() },
    breaker: { opens, hard: breaker.until(T0) },
    guard: { picks, asked: [guard.describe("a", "a", false) ?? null, guard.describe("a", "b", true), guard.describe("a", "b", false)] },
    quota: ([[429, "x"], [400, "usage limit"], [401, "rate limit"], [400, "bad"]] as const).map(([status, message]) => ({ status, message, quota: isQuotaError(status, message) })),
    cooldown: [{}, { "retry-after": "2" }, { "retry-after": "0.1" }, { "retry-after": "99999" }, { "retry-after": "x" }].map((h) => ({ headers: h, ms: cooldownFrom(h as Record<string, string>) })),
    words: ["429", "Too Many Requests", "concurrency limit", "try again in 5s", "boom", ""].map((m) => ({ message: m, limit: isRateLimitError(m) })),
    backoff: [1, 2, 4, 9].map((n) => ({ attempt: n, ms: [limitBackoffMs(n, () => 0), limitBackoffMs(n, () => 0.999)] })),
    sites: ["api.example.com", "a.b.example.co.il", "127.0.0.1", "localhost"].map((h) => ({ host: h, site: siteOf(h) ?? null })),
    sister: [["https://api.example.com", "https://eu.example.com"], ["https://api.example.com", "http://api.example.com"], ["http://lan.example.com", "http://lan.example.com"]].map(([a, b]) => ({ from: a, to: b, same: sameService(new URL(a!), new URL(b!)) })),
    redacted: redact(`Bearer abcdefghijklmnop and ${KEY} and sk-${"0".repeat(14)}`, KEY),
  };
}

async function pool(): Promise<Obj> {
  const cases: Obj[] = [];
  const registry = new ProviderRegistry();
  registry.registerFactory({ ...openAICompatibleFactory, type: "free-cloud", create: (c) => new FreeOnlyProvider(c) });
  for (const [id, host] of [["fc-groq", "groq.com"], ["fc-openrouter", "openrouter.ai"], ["fc-zhipu", "zhipu.example.com"]] as const) registry.add({ id, type: "free-cloud", baseUrl: `https://api.${host}/v1`, apiKey: KEY } as ProviderConfig);
  let settings: FreeCloudSettings = { order: ["fc-groq", "fc-openrouter", "fc-zhipu"], disabled: [], chatFallback: true, backgroundFallback: false, models: {} };
  let stored: Obj = {};
  const saves: unknown[] = [];
  const make = () => new FreeCloudPool({ registry, settings: () => settings, now: () => now, store: { load: () => structuredClone(stored) as never, save: (s) => void (stored = structuredClone(s) as unknown as Obj) } });
  let free = make();
  const stop = new AbortController();
  const turn = (use: "pick" | "chat" | "background" = "chat") => free.turn(use)({ messages: [{ role: "user", content: "My mail is dana@made-up.co.il" }], tools: [] }, stop.signal, () => undefined);
  const answer: Answer = { sse: [delta({ content: "ok" }), { usage: { prompt_tokens: 20, completion_tokens: 4 } }, "[DONE]"] };
  const limited: Answer = { status: 429, headers: { "retry-after": "30" }, json: { error: "rate limit reached" } };
  const run = async (why: string, script: Answer[], act: () => Promise<unknown>) => {
    saves.length = 0;
    await exchange(cases, why, script, act);
    Object.assign(cases.at(-1)!, { at: now - T0, status: free.status().filter((s) => s.configured), candidates: free.candidates("chat"), stored: structuredClone(stored) });
  };
  listAside = true;
  await run("the first in order answers", [answer], () => turn());
  await run("background use is not allowed", [], () => turn("background"));
  await run("limited: the next one answers", [limited, answer], () => turn());
  await run("the limited one is skipped", [answer], () => turn());
  await run("a rejected key pauses the provider", [{ status: 401, json: { error: `bad key ${KEY}` } }, answer], () => turn());
  now += 31_000;
  await run("the wait over, the first is back", [answer], () => turn());
  await run("all limited or paused", [limited, limited], () => turn());
  await run("nothing left to ask", [], () => turn());
  now += 2 * 3_600_000;
  free = make();
  await run("a restart keeps the day's counts", [answer], () => turn());
  await run("a daily limit waits for midnight in Los Angeles", [{ status: 429, json: { error: "requests per day" } }, answer], () => turn());
  now += 24 * 3_600_000;
  await run("three errors open the breaker", [{ status: 500 }, answer, { status: 500 }, answer, { status: 500 }, answer], async () => [await turn(), await turn(), await turn()]);
  settings = { ...settings, models: { "fc-groq": "example-model", "fc-openrouter": "example/paid-model" }, disabled: ["fc-zhipu"] };
  now += 3_600_000;
  await run("a model that costs money is never asked", [{ status: 500 }], () => turn());
  await run("the test button", [answer, limited, { status: 500 }], async () => [await free.test("fc-groq"), await free.test("fc-groq"), await free.test("fc-openrouter"), await free.test("fc-zhipu"), await free.test("none")]);
  now += 3_600_000;
  settings = { ...settings, models: {} };
  listAside = false;
  await run("free models only in the list", [{ json: { data: [{ id: "a:free", pricing: { prompt: "0", completion: "0" } }, { id: "b/paid", pricing: { prompt: "1", completion: "1" } }] } }], () => (registry.get("fc-openrouter") as FreeOnlyProvider).listModels());
  stop.abort();
  await run("stopped by the user", [], () => turn());
  settings = { ...settings, chatFallback: false, disabled: ["fc-groq", "fc-openrouter", "fc-zhipu"] };
  await run("chat use switched off", [], () => turn());
  await run("nothing set up", [], () => turn("pick"));
  now = T0;
  return { part: "pool", cases };
}

async function claudeAndCredits(root: string): Promise<Obj> {
  const credits: Obj[] = [];
  const key = (why: string, script: Answer[]) => exchange(credits, why, script, async () => (await fetchFreeUsage(KEY, fetch, "https://openrouter.ai/api/v1")) ?? null);
  await key("the day's count", [{ json: { data: { free_model_daily_requests: { used: 3, limit: 50 } } } }]);
  await key("with what is left, at the top level", [{ json: { free_model_daily_requests: { used: 60, limit: 50, remaining: -1 } } }]);
  await key("no count in the answer", [{ json: { data: {} } }]);
  await key("refused", [{ status: 401 }]);

  const checks: Obj[] = [];
  let st: { installed: boolean; loggedIn?: boolean; account?: string } = { installed: true, loggedIn: true };
  let found = true;
  let events: Array<Record<string, unknown>> = [];
  let fails = false;
  let runs: unknown[] = [];
  const watch = new ClaudeUsageWatch({
    root,
    now: () => now,
    cli: () => (found ? ({ command: "claude", args: [] } as never) : undefined),
    check: async () => st,
    run: async (_c, _cwd, args, onEvent) => {
      runs.push(args.map((a) => (a.startsWith(root) ? "<settings.json>" : a)));
      if (fails) throw new Error("made-up fault");
      for (const e of events) onEvent(e as never);
    },
    log: (line) => void runs.push(line),
  });
  const check = async (why: string, at: number, force = false) => {
    now = T0 + at * 60_000;
    runs = [];
    const result = await watch.check(force);
    const file = await readFile(join(root, "claude-code", "quota.json"), "utf8").then((t) => JSON.parse(t) as unknown, () => null);
    checks.push({ why, at, force, result, runs, file });
  };
  const limit = (window: string, used: number) => ({ kind: "limit", window, used, resetsAt: T0 / 1000 + 3600 });
  found = false;
  await check("not installed", 0);
  found = true;
  st = { installed: true, loggedIn: false };
  await check("not signed in", 0);
  st = { installed: true, loggedIn: true, account: "api-key" };
  await check("an API key, not a subscription", 0);
  st = { installed: true, loggedIn: true };
  await check("no windows in the answer", 0);
  events = [limit("five_hour", 20), limit("seven_day", 55)];
  await check("too soon", 5, true);
  await check("both windows", 11);
  await check("fresh enough", 15);
  await check("forced, but within the gap", 15, true);
  fails = true;
  await check("the run fails", 30);
  return { part: "usage", credits, numbers: { MIN_GAP_MS, EVERY_MS, probe: probeArgs("<settings.json>") }, checks };
}

async function main(): Promise<void> {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const root = await mkdtemp(join(tmpdir(), "providers-"));
  const lines = [await openai(), await anthropic(), await listing(), limits(), await pool(), await claudeAndCredits(root)];
  writeGolden("provider-calls", lines.map(masked));
  await rm(root, { recursive: true, force: true });
  server.closeAllConnections();
  server.close();
}
await main();
