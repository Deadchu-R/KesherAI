/**
 * KS-04 (docs/rust-cards/R17-free-cloud.md): what the first half of free-cloud.ts answers, for the Rust port
 * (apps/kesherd/crates/kesher-core/tests/free_cloud.rs). Made-up data only.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { CircuitBreaker, classifyProviderError, nextPtMidnight, parseDuration, RateLimiter, redact, retryAfterMs } from "./free-cloud.js";

const T0 = Date.UTC(2026, 11, 28, 12, 0, 0);
const KEY = "example-key-000000";

function cases(): unknown[] {
  const out: unknown[] = [];
  const add = (fn: string, input: unknown, result: unknown) => out.push({ fn, in: input, out: result ?? null });
  const texts: Array<[string, string[]]> = [
    ["", []], [`bad key ${KEY}`, [KEY]], ["short abc12 stays", ["abc12"]], [`twice ${KEY} ${KEY}`, [KEY, ""]],
    [`sk-${"a".repeat(12)} gsk_${"B".repeat(20)} hf_short pk-${"1".repeat(13)}. csk-${"c".repeat(12)}`, []],
    [`task-${"a".repeat(20)} ssk-${"a".repeat(20)}`, []], ["Authorization: bearer abcdefghijkl.mnop+/~ end", []], ["BEARER\t \nabcdefghijklmnop", []],
    ["Bearer short", []], [`מפתח שגוי: ${KEY} שלום`, [KEY]],
  ];
  for (const [text, keys] of texts) add("redact", { text, keys }, redact(text, ...keys));
  for (const d of ["5", "1.5", " 7.66s ", "2m59.56s", "1h", "1h2m", "120ms", "300ms later", "1.s", ".5s", "1.2.3s", "5 s", "5S", "-5", "soon", "", "  ", "שעה", "0", "0.0004", "1e3"]) add("duration", { text: d }, parseDuration(d));
  const clocks = [T0, Date.UTC(2026, 6, 1, 3), Date.UTC(2026, 5, 30, 10), Date.UTC(2026, 11, 31, 12), Date.UTC(2027, 0, 1, 3), Date.UTC(2027, 1, 28, 20), Date.UTC(2028, 1, 28, 20),
    Date.UTC(2027, 2, 13, 12), Date.UTC(2027, 2, 14, 7, 59), Date.UTC(2027, 2, 14, 8), Date.UTC(2027, 2, 14, 12), Date.UTC(2027, 10, 6, 12), Date.UTC(2027, 10, 7, 6, 59), Date.UTC(2027, 10, 7, 8), Date.UTC(2027, 10, 7, 12), T0 + 86_399_999];
  for (const now of clocks) add("midnight", { now }, nextPtMidnight(now));
  const http = "Mon, 28 Dec 2026 12:05:00 GMT";
  const waits: Array<[Record<string, string>, string]> = [
    [{}, ""], [{ "retry-after": "" }, "x"], [{ "retry-after": "12" }, "x"], [{ "retry-after": "1m30s" }, "x"], [{ "retry-after": http }, "x"], [{ "retry-after": "Mon, 28 Dec 2026 11:00:00 GMT" }, "x"],
    [{ "retry-after": "2026-12-28T12:01:00Z" }, "x"], [{ "retry-after": "2026-12-28T14:01:00+02:00" }, "x"], [{ "retry-after": "soon" }, "x"],
    [{ "x-ratelimit-reset-requests": "1m30s", "x-ratelimit-reset-tokens": "2s" }, "x"], [{ "ratelimit-reset": "4" }, "x"], [{ "x-ratelimit-reset-requests": "", "x-ratelimit-reset": String(T0 / 1000 + 90) }, "x"],
    [{ "x-ratelimit-reset": String(T0 + 5000) }, "x"], [{ "x-ratelimit-reset": "1" }, "x"], [{ "x-ratelimit-reset": " " }, "x"], [{ "x-ratelimit-reset": "never" }, "x"], [{ "x-ratelimit-reset": "" }, "x"],
    [{}, "Please TRY AGAIN IN 2.5s."], [{}, "try again in\n1m2s now"], [{}, "try again in a while"], [{}, `try again after ${http}.`], [{}, `Try again after ${http} !!\nmore`],
    [{}, "try again after 30s."], [{}, "try again after ..."], [{}, "try again after a while"], [{}, "Requests Per Day reached"], [{ "retry-after": "999999" }, "daily limit"], [{}, "your RPD is used"], [{}, "wRPDx"], [{}, "המכסה היומית נגמרה"],
  ];
  for (const [headers, message] of waits) add("wait", { headers, message, now: T0 }, retryAfterMs(headers, message, T0));
  const errors: Array<[number | null, Record<string, string>, string]> = [
    [null, {}, "Stopped."], [null, {}, "This operation was aborted"], [0, {}, "stopped"], [500, {}, "aborted"], [401, {}, "no"], [403, {}, "limit: 0"], [400, {}, "bad"], [402, {}, "pay"], [429, {}, "limit: 0"],
    [429, {}, "Limit:0 for this model"], [429, {}, "limit 05"], [429, {}, "quota = 0"], [500, {}, "quota:0"], [429, { "retry-after": "12" }, "slow down"], [429, { "retry-after": "0" }, "x"], [429, {}, "no time given"],
    [429, {}, "requests per day exceeded"], [503, { "retry-after": "5" }, "model overloaded"], [503, {}, "RESOURCE_EXHAUSTED"], [503, {}, "down"], [500, {}, "boom"], [null, {}, "boom"], [404, {}, "מודל לא קיים"],
  ];
  const random = Math.random;
  for (const r of [0, 0.999999]) {
    Math.random = () => r;
    for (const [status, headers, message] of errors) add("classify", { status, headers, message, now: T0, random: r }, classifyProviderError(status ?? undefined, headers, message, T0));
  }
  Math.random = random;
  const steps: Array<[string, number, unknown?]> = [
    ["note", 0], ["note", 1], ["check", 2], ["note", 61], ["tokens", 62, 10.9], ["tokens", 62, -5], ["tokens", 62, 0], ["check", 200], ["check", 43_200],
    ["rejected", 43_201], ["rejected", 43_300], ["rejected", 43_400], ["rejected", 43_500], ["rejected", 43_600], ["rejected", 43_700], ["rejected", 43_800], ["success", 43_900], ["rejected", 45_000], ["wait", 50_000, "0"], ["wait", 50_001, "600"],
    ["tokens", 90_000, 7], ["note", 90_001],
  ];
  for (const limits of [{ rpm: 2, rpd: 3 }, { rpm: 0, rpd: 0 }, { rpm: 1, rpd: 0 }]) {
    const limiter = new RateLimiter(limits);
    const trace = steps.map(([act, s, arg]) => {
      const t = T0 + s * 1000;
      let result: unknown = null;
      if (act === "note") limiter.note(t);
      else if (act === "rejected") result = limiter.rejected({}, "x", t);
      else if (act === "wait") result = limiter.rejected({ "retry-after": String(arg) }, "x", t);
      else if (act === "success") limiter.success();
      else if (act === "tokens") limiter.addTokens(Number(arg), t);
      return { act, s, arg: arg ?? null, result, check: limiter.check(t), usage: limiter.usage(t), tokens: limiter.tokens(t), kept: limiter.snapshot() };
    });
    add("limiter", { ...limits, now: T0 }, trace);
  }
  const saved: unknown[] = [null, {}, { day: "2026-12-28", dayUsed: 4, dayTokens: 9, blockedUntil: T0 + 1000 }, { day: "2026-12-27", dayUsed: 4, dayTokens: 9, blockedUntil: 5 },
    { day: 7, dayUsed: "4", dayTokens: -1, blockedUntil: "9" }, { day: "2026-12-28", dayUsed: -3, dayTokens: 1e20, blockedUntil: -1 }, "text", 0];
  for (const s of saved) {
    const limiter = new RateLimiter({ rpm: 1, rpd: 1 });
    limiter.restore(s as never, T0);
    add("restore", { saved: s, now: T0 }, limiter.snapshot());
  }
  for (const [threshold, openMs] of [[3, 600_000], [1, 10]] as const) {
    const breaker = new CircuitBreaker(threshold, openMs);
    const acts = ["fail", "fail", "fail", "fail", "ok", "fail", "hard", "ok", "hard"];
    const trace = acts.map((act, i) => {
      const t = T0 + i;
      if (act === "ok") breaker.success();
      else breaker.failure(t, act === "hard");
      return { act, allow: breaker.allow(t), until: breaker.until(t), later: breaker.allow(t + openMs) };
    });
    add("breaker", { threshold, openMs, now: T0 }, trace);
  }
  return out;
}

test("free-cloud rules: the recording for the Rust port is what the TypeScript answers", () => {
  const made = cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("free_cloud", made);
  assert.deepEqual(readGolden("free_cloud").map((c) => JSON.stringify(c)), made.map((c) => JSON.stringify(c)));
});
