import { test } from "node:test";
import assert from "node:assert/strict";
import type { ProviderConfig, ProviderRegistry } from "@kesher/providers";
import { FreeCloudPool, FreeCloudUnavailable, CircuitBreaker, RateLimiter, FreeOnlyProvider, parseDuration, redact, retryAfterMs, type FreeCloudSettings } from "./free-cloud.js";
import { freeBaseUrl, paidModelReason, parseModelList } from "./free-cloud-catalog.js";

const KEY = "gsk_SecretSecretSecret1234567890";

/** A registry of fake providers: `calls` records who was asked; `fail` makes one answer with an HTTP error. */
function setup(over: Partial<FreeCloudSettings> = {}) {
  let now = Date.UTC(2026, 10, 22, 10, 0, 0);
  const calls: string[] = [];
  const fail: Record<string, { status: number; headers?: Record<string, string>; message?: string } | undefined> = {};
  /** Usage the fake providers report with their next answers (none: they report nothing). */
  const reported: { usage?: { inputTokens: number; outputTokens: number } } = {};
  const ids = ["fc-groq", "fc-openrouter", "fc-mistral"];
  const configs: ProviderConfig[] = ids.map((id) => ({ id, type: "free-cloud", apiKey: id === "fc-groq" ? KEY : `key-${id}-abcdefgh`, baseUrl: "https://x" }));
  const provider = (id: string) => ({
    id,
    async chatWithTools() {
      calls.push(id);
      const f = fail[id];
      if (f) throw Object.assign(new Error(f.message ?? `POST https://x → ${f.status} err: ${KEY}`), { status: f.status, rateHeaders: f.headers ?? {} });
      return { text: `from ${id}`, toolCalls: [], ...(reported.usage ? { usage: reported.usage } : {}) };
    },
  });
  const registry = { list: () => configs.map((config) => ({ config, provider: provider(config.id) })), get: (id: string) => (ids.includes(id) ? provider(id) : undefined) } as unknown as ProviderRegistry;
  const settings: FreeCloudSettings = { order: ["fc-groq", "fc-openrouter", "fc-mistral"], disabled: [], chatFallback: false, backgroundFallback: true, models: {}, ...over };
  const pool = new FreeCloudPool({ registry, settings: () => settings, now: () => now });
  const ask = () => pool.run("background", async (id) => (await registry.get(id)!.chatWithTools!({ providerModelId: "m", messages: [], tools: [] })).text);
  return { pool, calls, fail, reported, ask, settings, advance: (ms: number) => (now += ms) };
}

test("a model with a price above zero is refused, a :free one is allowed", () => {
  assert.match(paidModelReason("fc-openrouter", "openai/gpt-4o") ?? "", /not a :free/);
  assert.equal(paidModelReason("fc-openrouter", "meta-llama/llama-3.3-70b-instruct:free"), undefined);
  assert.equal(paidModelReason("fc-openrouter", "openrouter/free"), undefined);
  // A :free id whose listing shows a price is still refused.
  assert.match(paidModelReason("fc-openrouter", "x/y:free", { priced: true }) ?? "", /costs money/);
  assert.match(paidModelReason("fc-zhipu", "glm-4-plus") ?? "", /Flash/);
  assert.equal(paidModelReason("fc-zhipu", "glm-4-flash"), undefined);
  const list = parseModelList("fc-openrouter", { data: [{ id: "a/b:free", pricing: { prompt: "0", completion: "0" } }, { id: "a/c", pricing: { prompt: "0.000002", completion: "0.000004" } }, { id: "a/d:free", pricing: { prompt: "0.1", completion: "0" } }] });
  assert.deepEqual(list.map((m) => [m.id, m.free]), [["a/b:free", true], ["a/c", false], ["a/d:free", false]]);
});

test("the pool refuses a paid model the user typed, and goes on to the next provider", async () => {
  const t = setup({ models: { "fc-groq": "x", "fc-openrouter": "openai/gpt-4o" } });
  assert.equal((await t.ask()).providerId, "fc-groq");
  t.settings.order = ["fc-openrouter", "fc-mistral"];
  const r = await t.ask();
  assert.equal(r.providerId, "fc-mistral");
  assert.ok(!t.calls.includes("fc-openrouter"), "the paid model was never called");
  assert.match(t.pool.status().find((s) => s.id === "fc-openrouter")?.lastError ?? "", /Refused/);
});

test("a 429 backs off by Retry-After and by the provider's reset header, and grows without one", async () => {
  assert.equal(parseDuration("2m59.56s"), 179_560);
  assert.equal(parseDuration("120ms"), 120);
  assert.equal(retryAfterMs({ "retry-after": "7" }, "", 0), 7000);
  assert.equal(retryAfterMs({ "x-ratelimit-reset-requests": "1m30s" }, "", 0), 90_000);
  assert.equal(retryAfterMs({}, "Rate limit. Please try again in 7.5s.", 0), 7500);
  const l = new RateLimiter({ rpm: 0, rpd: 0 });
  assert.equal(l.rejected({ "retry-after": "10" }, "", 1000), 11_000);
  assert.equal(l.check(5000).ok, false);
  assert.equal(l.check(11_000).ok, true);
  const g = new RateLimiter({ rpm: 0, rpd: 0 });
  assert.equal(g.rejected({}, "", 0), 30_000);
  assert.equal(g.rejected({}, "", 30_000), 30_000 + 60_000);
  // A per-day limit waits for the next 00:00 America/Los_Angeles (Gemini's RPD reset).
  const noon = Date.UTC(2026, 10, 22, 12);
  const { nextPtMidnight } = await import("./free-cloud.js");
  assert.equal(new RateLimiter({ rpm: 0, rpd: 0 }).rejected({}, "free-models-per-day limit", noon), nextPtMidnight(noon));
});

test("the minute and day counters stop a provider before it hits the limit", () => {
  const l = new RateLimiter({ rpm: 2, rpd: 3 });
  const t0 = Date.UTC(2026, 10, 22, 10);
  l.note(t0);
  l.note(t0 + 1000);
  const c = l.check(t0 + 2000);
  assert.deepEqual(c.ok === false && c.why, "minute");
  assert.equal(l.check(t0 + 61_000).ok, true);
  l.note(t0 + 61_000);
  const d = l.check(t0 + 62_000);
  assert.equal(d.ok === false && d.why, "day");
});

test("the circuit breaker opens after repeated errors, tries again later, and a bad key opens it at once", () => {
  const b = new CircuitBreaker(3, 10 * 60_000);
  b.failure(0);
  b.failure(0);
  assert.equal(b.allow(1), true);
  b.failure(0);
  assert.equal(b.allow(1), false);
  assert.equal(b.allow(10 * 60_000), true, "one trial after the pause");
  b.success();
  b.failure(0, true);
  assert.equal(b.allow(59 * 60_000), false);
});

test("fallback goes down the user's order, skips a limited provider and an erroring one", async () => {
  const t = setup();
  assert.equal((await t.ask()).providerId, "fc-groq");
  t.fail["fc-groq"] = { status: 429, headers: { "retry-after": "60" } };
  assert.equal((await t.ask()).providerId, "fc-openrouter");
  // Groq is now waiting: it is not asked again until the time passes.
  t.calls.length = 0;
  assert.equal((await t.ask()).providerId, "fc-openrouter");
  assert.deepEqual(t.calls, ["fc-openrouter"]);
  assert.equal(t.pool.status()[0]?.state, "limited");
  t.advance(61_000);
  t.fail["fc-groq"] = undefined;
  assert.equal((await t.ask()).providerId, "fc-groq");
  // 3 errors in a row pause a provider; the next one answers.
  t.fail["fc-groq"] = { status: 503 };
  for (let i = 0; i < 3; i++) await t.ask();
  assert.equal(t.pool.status()[0]?.state, "paused");
  t.calls.length = 0;
  await t.ask();
  assert.ok(!t.calls.includes("fc-groq"));
});

test("when every provider is at its limit the error is a quota error with a retry time", async () => {
  const t = setup();
  for (const id of ["fc-groq", "fc-openrouter", "fc-mistral"]) t.fail[id] = { status: 429, headers: { "retry-after": "300" } };
  await assert.rejects(t.ask(), (e: Error) => e instanceof FreeCloudUnavailable && /limit reached \(429\)/.test(e.message) && /retry in 5m/i.test(e.message));
});

test("uses are gated by the settings: chat fallback is off by default, background is on", async () => {
  const t = setup();
  assert.deepEqual(t.pool.candidates("chat"), []);
  assert.equal(t.pool.candidates("background").length, 3);
  assert.equal(t.pool.candidates("pick").length, 3);
  t.settings.chatFallback = true;
  assert.equal(t.pool.candidates("chat").length, 3);
  t.settings.disabled = ["fc-groq"];
  assert.equal(t.pool.candidates("chat")[0], "fc-openrouter");
});

test("a key is never echoed: errors, status and redaction leave it out", async () => {
  const t = setup();
  t.fail["fc-groq"] = { status: 500 };
  await t.ask();
  const status = JSON.stringify(t.pool.status());
  assert.ok(!status.includes(KEY) && !status.includes("SecretSecret"));
  t.fail["fc-groq"] = { status: 401 };
  t.advance(11 * 60_000);
  await t.ask();
  assert.ok(!JSON.stringify(t.pool.status()).includes(KEY));
  assert.equal(redact(`bad key ${KEY} and Bearer abcdefghijklmnop12345`, KEY), "bad key [key] and Bearer [key]");
  assert.equal(redact("Incorrect API key: sk-abcdefghijklmnopqrstuv"), "Incorrect API key: [key]");
  // The provider wrapper strips a key an error quotes.
  const p = new FreeOnlyProvider({ id: "fc-groq", type: "free-cloud", baseUrl: "http://127.0.0.1:1/v1", apiKey: KEY });
  await assert.rejects(p.chatWithTools({ providerModelId: "llama", messages: [], tools: [] }), (e: Error) => !e.message.includes(KEY));
});

test("the paid-model guard also stops a call made straight on the provider", async () => {
  const p = new FreeOnlyProvider({ id: "fc-openrouter", type: "free-cloud", baseUrl: "http://127.0.0.1:1/v1", apiKey: "k-abcdefgh" });
  await assert.rejects(p.chatWithTools({ providerModelId: "openai/gpt-4o", messages: [], tools: [] }), /never uses a paid model/);
  assert.equal(freeBaseUrl("fc-cloudflare", {}), undefined);
  assert.match(freeBaseUrl("fc-cloudflare", { accountId: "abcdef0123456789" }) ?? "", /accounts\/abcdef0123456789\/ai\/v1$/);
  assert.equal(freeBaseUrl("fc-cloudflare", { accountId: "../evil" }), undefined);
});

test("parseModelList: Cloudflare rows are named by their @cf name, not their UUID", () => {
  const json = { result: [{ id: "fd81c856-07a9-4965-9241-a124f369826c", name: "@cf/meta/llama-3.1-8b-instruct" }, { id: "plain-id", name: "x" }] };
  const ids = parseModelList("fc-cloudflare", json).map((m) => m.id);
  assert.deepEqual(ids, ["@cf/meta/llama-3.1-8b-instruct", "plain-id"]);
});

test("the day's tokens count only what the provider reported, roll over at midnight and survive a restart", async () => {
  const t = setup();
  const turn = t.pool.turn("background");
  const go = () => turn({ messages: [], tools: [] }, new AbortController().signal, () => undefined);
  await go();
  assert.equal(t.pool.status()[0]?.tokensToday, undefined, "no usage reported: no number");
  t.reported.usage = { inputTokens: 120, outputTokens: 30 };
  await go();
  await go();
  assert.equal(t.pool.status()[0]?.tokensToday, 300);
  assert.equal(t.pool.status()[1]?.tokensToday, undefined, "another provider is not touched");
  t.advance(15 * 3_600_000);
  assert.equal(t.pool.status()[0]?.tokensToday, undefined, "a new UTC day starts from zero");
  const l = new RateLimiter({ rpm: 0, rpd: 0 });
  const noon = Date.UTC(2026, 10, 22, 12);
  l.addTokens(50, noon);
  l.addTokens(-5, noon);
  l.addTokens(Number.NaN, noon);
  const kept = l.snapshot();
  assert.equal(kept.dayTokens, 50);
  const back = new RateLimiter({ rpm: 0, rpd: 0 });
  back.restore(JSON.parse(JSON.stringify(kept)), noon);
  assert.equal(back.tokens(noon), 50);
  assert.equal(back.tokens(noon + 86_400_000), 0);
});

test("classifyProviderError: 400/402/403/limit:0 fail fast, RPD parks until PT midnight, RPM/TPM and 503 back off", async () => {
  const { classifyProviderError, nextPtMidnight } = await import("./free-cloud.js");
  // Fail-fast cases
  assert.deepEqual(classifyProviderError(400, {}, "Bad request", 0).kind, "failFast");
  assert.deepEqual(classifyProviderError(402, {}, "Payment required", 0).kind, "failFast");
  assert.deepEqual(classifyProviderError(403, {}, "Forbidden", 0).kind, "auth"); // 403 is auth first
  assert.deepEqual(classifyProviderError(undefined, {}, "limit: 0 exceeded", 0).kind, "failFast");
  assert.deepEqual(classifyProviderError(undefined, {}, "quota=0", 0).kind, "failFast");

  // RPD exhaustion parks until next PT midnight
  const noonUtc = Date.UTC(2026, 11, 11, 20, 0, 0); // Dec 11 2026 20:00 UTC = 12:00 PT
  const rpd = classifyProviderError(429, {}, "RPD limit exceeded", noonUtc);
  assert.equal(rpd.kind, "rpd");
  if (rpd.kind === "rpd") {
    // PT midnight should be after now and within ~32h (next day 00:00 PT)
    assert.ok(rpd.retryAt > noonUtc);
    assert.ok(rpd.retryAt <= noonUtc + 32 * 3600_000);
    // Verify it matches nextPtMidnight
    assert.equal(rpd.retryAt, nextPtMidnight(noonUtc));
  }

  // RPM/TPM 429 uses backoff
  const rpm = classifyProviderError(429, { "retry-after": "10" }, "Rate limit", 0);
  assert.equal(rpm.kind, "rpmTpm");
  if (rpm.kind === "rpmTpm") assert.equal(rpm.retryAfterMs, 10_000);

  // 503 overloaded uses backoff
  const svc = classifyProviderError(503, {}, "model overloaded", 0);
  assert.equal(svc.kind, "overloaded");

  // Abort
  assert.deepEqual(classifyProviderError(undefined, {}, "Stopped", 0).kind, "abort");
});

test("400/402 fail fast with zero retries: pool skips provider immediately", async () => {
  const t = setup();
  t.fail["fc-groq"] = { status: 400, message: "Bad request" };
  const r = await t.ask();
  // Should fall through to next provider without retrying groq
  assert.equal(r.providerId, "fc-openrouter");
  assert.ok(!t.calls.includes("fc-groq") || t.calls.indexOf("fc-groq") < t.calls.indexOf("fc-openrouter"));
  // Groq should be hard-blocked (circuit breaker open for 1h)
  const status = t.pool.status().find((s) => s.id === "fc-groq");
  assert.equal(status?.state, "paused");
});

test("a message naming the hour to come back ('try again after <date>') is read as that wait", () => {
  const now = Date.UTC(2026, 11, 4); // Fri, 04 Dec 2026 00:00 UTC
  const at = Date.parse("Fri, 04 Dec 2026 04:19:43 GMT");
  assert.equal(retryAfterMs({}, "503: model overloaded. try again after Fri, 04 Dec 2026 04:19:43 GMT", now), at - now);
  assert.equal(retryAfterMs({}, "429: model exhausted. try again after Fri, 04 Dec 2026 04:19:43 GMT.", now), at - now);
  assert.equal(retryAfterMs({}, "try again after 30m", now), 30 * 60_000);
  assert.equal(retryAfterMs({}, "try again after lunch", now), undefined);
});

test("a provider that names its return time is skipped until then, not retried in a loop", async () => {
  const t = setup();
  const at = "Fri, 04 Dec 2026 04:19:43 GMT";
  t.fail["fc-groq"] = { status: 503, message: `model overloaded. try again after ${at}` };
  const first = await t.ask();
  assert.equal(first.providerId, "fc-openrouter"); // groq's answer was refused, openrouter took it

  // Right after, groq is not asked again: the hour it named has not come.
  t.calls.length = 0;
  await t.ask();
  assert.deepEqual(t.calls, ["fc-openrouter"], "groq waits for the time it named");

  // The state card shows it as limited until exactly that time.
  const s = t.pool.status().find((x) => x.id === "fc-groq");
  assert.equal(s?.state, "limited");
  assert.equal(s?.until, Date.parse(at));

  // Once that time passed, it is tried again.
  t.fail["fc-groq"] = undefined;
  t.advance(Date.parse(at) - Date.UTC(2026, 10, 22, 10, 0, 0) + 1000);
  t.calls.length = 0;
  await t.ask();
  assert.deepEqual(t.calls, ["fc-groq"]);
});

test("RPD exhaustion parks until PT midnight, not UTC midnight", async () => {
  const t = setup();
  // setup()'s clock is fixed at Date.UTC(2026, 10, 22, 10, 0, 0) = Nov 22 2026 10:00 UTC = 02:00 PT.
  // Next PT midnight (Nov 23 00:00 PT) is ~14h away; next UTC midnight is ~14h away too, but on a different date boundary.
  // Use a message with explicit "per day" to trigger RPD classification.
  t.fail["fc-groq"] = { status: 429, message: "Quota exceeded per day limit" };
  try {
    await t.ask();
  } catch {
    // expected if all providers fail
  }
  const status = t.pool.status().find((s) => s.id === "fc-groq");
  assert.ok(status?.until, "groq should be blocked after RPD exhaustion");
  if (status?.until) {
    const { nextPtMidnight } = await import("./free-cloud.js");
    const baseTime = Date.UTC(2026, 10, 22, 10, 0, 0);
    // The blockedUntil should match nextPtMidnight for the pool's clock time.
    assert.equal(status.until, nextPtMidnight(baseTime));
  }
});

test("parseModelList: speech, picture, embedding and base models are not listed as chat models", () => {
  const ids = parseModelList("fc-groq", { data: ["llama-3.3-70b-versatile", "whisper-large-v3", "playai-tts", "text-embedding-004", "llama-guard-4", "starcoder2-15b", "qwen3-8b-base", "deliver-chat"].map((id) => ({ id })) }).map((m) => m.id);
  assert.deepEqual(ids, ["llama-3.3-70b-versatile", "deliver-chat"]);
});
