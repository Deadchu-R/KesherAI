/**
 * Tests for the rate-limit / quota parser (task r-20261202-59): 429, `RESOURCE_EXHAUSTED`, `Retry-After`,
 * `x-ratelimit-*`, and the raw text of a CLI / ACP wrapper.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { findRemainingInText, findRetryInText, parseDurationMs, parseRateLimitSignal, parseRetryAfter, pickRateLimitHeaders } from "./rate-limit-parse.js";

const AT = Date.parse("2026-12-05T06:29:00Z");

test("parseDurationMs: seconds, durations and HTTP seconds", () => {
  assert.equal(parseDurationMs("30"), 30_000);
  assert.equal(parseDurationMs("90s"), 90_000);
  assert.equal(parseDurationMs("1m30s"), 90_000);
  assert.equal(parseDurationMs("2h"), 7_200_000);
  assert.equal(parseDurationMs("1d"), 86_400_000);
  assert.equal(parseDurationMs("500ms"), 500);
  assert.equal(parseDurationMs(""), undefined);
  assert.equal(parseDurationMs("soon"), undefined);
});

test("parseRetryAfter: seconds, duration and an HTTP date", () => {
  assert.equal(parseRetryAfter("45", AT), 45_000);
  assert.equal(parseRetryAfter("1m30s", AT), 90_000);
  assert.equal(parseRetryAfter("2026-12-05T06:30:00Z", AT), 60_000);
  assert.equal(parseRetryAfter(undefined, AT), undefined);
  assert.equal(parseRetryAfter("Fri, 05 Dec 2026 06:31:00 GMT", AT), 120_000);
});

test("parseRateLimitSignal: a 429 with retry-after and x-ratelimit headers", () => {
  const s = parseRateLimitSignal({
    status: 429,
    headers: { "Retry-After": "30", "X-RateLimit-Remaining-Requests": "0", "X-RateLimit-Limit-Requests": "60", "Content-Type": "application/json" },
    text: '{"error":{"message":"Too many requests","status":"RESOURCE_EXHAUSTED"}}',
    now: AT,
  });
  assert.equal(s.status, 429);
  assert.equal(s.kind, "quota-exhausted");
  assert.equal(s.retryMs, 30_000);
  assert.equal(s.remaining, 0);
  assert.equal(s.code, "RESOURCE_EXHAUSTED");
  assert.equal(s.headers["retry-after"], "30");
  assert.equal(s.headers["x-ratelimit-limit-requests"], "60");
  assert.equal(s.headers["content-type"], undefined, "only rate-limit headers are kept");
  assert.match(s.raw, /RESOURCE_EXHAUSTED/, "the raw body is kept");
});

test("parseRateLimitSignal: a plain 429 with no headers reads as a rate limit and keeps the text", () => {
  const s = parseRateLimitSignal({ status: 429, text: "Error: too many requests, please try again later.", now: AT });
  assert.equal(s.kind, "rate-limit");
  assert.equal(s.raw, "Error: too many requests, please try again later.");
  assert.equal(s.retryMs, undefined);
});

test("parseRateLimitSignal: a CLI wrapper line that lost its headers still reads the wait and the code", () => {
  const s = parseRateLimitSignal({ text: "gemini cli failed: RESOURCE_EXHAUSTED retry in 1h35m, model gemini-2.5-pro, 23 left", now: AT });
  assert.equal(s.kind, "quota-exhausted");
  assert.equal(s.retryMs, 5_700_000);
  assert.equal(s.resource, "gemini-2.5-pro");
  assert.equal(s.remaining, 23);
  assert.equal(s.code, "RESOURCE_EXHAUSTED");
  assert.equal(s.raw.includes("retry in 1h35m"), true);
});

test("parseRateLimitSignal: a reset date in the body", () => {
  const s = parseRateLimitSignal({ status: 429, text: `{"error":{"status":"RESOURCE_EXHAUSTED","details":[{"meta":{"resetAt":"2026-12-05T07:30:00Z"}}]}}`, now: AT });
  assert.equal(s.resetAt, Date.parse("2026-12-05T07:30:00Z"));
  assert.equal(s.kind, "quota-exhausted");
});

test("parseRateLimitSignal: an unknown error is unknown but still keeps the raw text", () => {
  const s = parseRateLimitSignal({ status: 500, text: "socket hang up", now: AT });
  assert.equal(s.kind, "unknown");
  assert.equal(s.raw, "socket hang up");
  assert.deepEqual(s.headers, {});
});

test("parseRateLimitSignal: the raw text is cut, never dropped", () => {
  const long = "x".repeat(2000);
  const s = parseRateLimitSignal({ status: 429, text: long, now: AT });
  assert.equal(s.raw.length, 600);
  assert.ok(long.startsWith(s.raw));
});

test("pickRateLimitHeaders: Headers, a plain object and a Map all work, lower-cased", () => {
  const h = new Headers({ "Retry-After": "5", "X-RateLimit-Reset": "30" });
  assert.deepEqual(pickRateLimitHeaders(h), { "retry-after": "5", "x-ratelimit-reset": "30" });
  assert.deepEqual(pickRateLimitHeaders({ "ratelimit-limit": "10", Authorization: "secret" }), { "ratelimit-limit": "10" });
  assert.deepEqual(pickRateLimitHeaders(new Map([["X-RateLimit-Remaining", "2"]])), { "x-ratelimit-remaining": "2" });
  assert.deepEqual(pickRateLimitHeaders(undefined), {});
});

test("findRetryInText / findRemainingInText read a wrapper's line", () => {
  assert.equal(findRetryInText("try again in 2m"), 120_000);
  assert.equal(findRetryInText("rate limited, resets at 30s"), 30_000);
  assert.equal(findRemainingInText("remaining: 1,200 requests"), 1200);
  assert.equal(findRetryInText("no wait here"), undefined);
});