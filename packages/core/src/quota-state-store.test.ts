/**
 * Tests for the SQLite QuotaState store (task r-20261202-59): parsing and persisting 429 / RESOURCE_EXHAUSTED /
 * Retry-After / x-ratelimit-* with the raw error context kept, across a CLI's text and an ACP-shaped error.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { SQLiteQuotaStateStore, type QuotaState } from "./quota-state-store.js";

const AT = Date.parse("2026-12-05T06:29:00Z");
const at = () => AT;
const store = (): SQLiteQuotaStateStore => new SQLiteQuotaStateStore(":memory:", at, 3);

/** ACP's error shape, as a wrapper prints it on one line. */
const ACP_ERROR = '{"jsonrpc":"2.0","error":{"code":-32603,"message":"prompt failed: 429 Too Many Requests \\"{\\\\"error\\\\":{\\\\":\\"\\\\"code\\\\":429,\\\\":\\"\\\\"message\\\\":\\\\":\\"You have exhausted your capacity\\\\"}\\"}","data":{}},"id":1}';

test("record: a 429 with headers is parsed and stored, out until the retry passes", () => {
  const s = new SQLiteQuotaStateStore(":memory:", () => AT);
  const state = s.record({
    providerId: "gemini",
    group: "gemini",
    status: 429,
    headers: { "Retry-After": "120", "X-RateLimit-Remaining-Requests": "0", "X-RateLimit-Limit-Requests": "60" },
    text: '{"error":{"message":"Too many requests","status":"RESOURCE_EXHAUSTED"}}',
  });
  assert.ok(state);
  assert.equal(state!.kind, "quota-exhausted");
  assert.equal(state!.status, 429);
  assert.equal(state!.code, "RESOURCE_EXHAUSTED");
  assert.equal(state!.until, AT + 120_000);
  assert.equal(state!.out, true);
  assert.equal(state!.remaining, 0);
  assert.equal(state!.limit, 60);
  assert.equal(state!.headers["retry-after"], "120");
  assert.match(state!.raw, /RESOURCE_EXHAUSTED/);

  const back = s.get("gemini");
  assert.equal(back?.kind, "quota-exhausted");
  assert.equal(back?.group, "gemini");
  assert.equal(back?.out, true);
  assert.equal(back?.signals, 1);
  assert.deepEqual(back?.headers, state!.headers, "the headers come back from SQLite as they went in");
  assert.equal(back?.raw, state!.raw, "the raw error text is kept");
});

test("record then a later signal: one row per provider, the signals counted, the newest wins", () => {
  const s = store();
  s.record({ providerId: "claude", status: 429, headers: { "Retry-After": "10" }, text: "rate_limit_exceeded" });
  s.record({ providerId: "claude", status: 400, text: "invalid api key" });
  const back = s.get("claude");
  assert.equal(back?.signals, 2);
  assert.equal(back?.status, 400);
  assert.equal(back?.kind, "unknown");
  assert.equal(back?.out, false);
  const events = s.events("claude");
  assert.equal(events.length, 2);
  assert.equal(events[0]!.signal.status, 400, "newest first");
  assert.equal(events[1]!.signal.kind, "rate-limit");
  assert.equal(events[1]!.signal.code, "rate_limit_exceeded");
});

test("observe: only signals that say 'limit' are stored", () => {
  const s = store();
  assert.equal(s.observe({ providerId: "local", status: 200, text: "ok" }), undefined);
  assert.equal(s.get("local"), undefined);
  const st = s.observe({ providerId: "local", status: 200, text: "quota exceeded for today" });
  assert.equal(st?.kind, "quota-exhausted");
  assert.ok(s.get("local"));
});

test("observe: a 429 with no text and only headers is still stored", () => {
  const s = store();
  const st = s.observe({ providerId: "opencode", status: 429, headers: new Headers({ "Retry-After": "30" }) });
  assert.equal(st?.status, 429);
  assert.equal(st?.retryMs === undefined, true);
  assert.equal(st?.until, AT + 30_000);
  assert.equal(st?.out, true);
});

test("a CLI wrapper's one-line error keeps its code, wait, model and text", () => {
  const s = store();
  const st = s.record({ providerId: "acp-gemini", text: "gemini cli failed: RESOURCE_EXHAUSTED retry in 1h35m, model gemini-2.5-pro, 23 left" });
  assert.equal(st?.kind, "quota-exhausted");
  assert.equal(st?.code, "RESOURCE_EXHAUSTED");
  assert.equal(st?.until, AT + 5_700_000);
  assert.equal(st?.resource, "gemini-2.5-pro");
  assert.equal(st?.remaining, 23);
  assert.equal(st?.status, 0, "not an HTTP answer");
  assert.equal(s.events("acp-gemini")[0]!.signal.raw, st!.raw);
});

test("an ACP error body keeps its raw text and reads the 429 out of it", () => {
  const s = store();
  const st = s.record({ providerId: "acp-claude", text: ACP_ERROR });
  assert.equal(st!.status, 0);
  assert.equal(st!.kind, "rate-limit", "the 429 inside the wrapper's message is read");
  assert.equal(st!.raw, ACP_ERROR, "the whole ACP error is kept, nothing dropped");
  assert.ok(st!.raw.includes("-32603"));
});

test("blocked / all / clear", () => {
  const s = store();
  s.record({ providerId: "a", status: 429, headers: { "Retry-After": "60" }, text: "rate limited" });
  s.record({ providerId: "b", status: 429, headers: { "Retry-After": "10" }, text: "rate limited" });
  const blocked: QuotaState[] = s.blocked(AT);
  assert.deepEqual(blocked.map((b) => b.providerId), ["a", "b"], "longest wait first");
  assert.equal(s.blocked(AT + 61_000).length, 1, "only b is still blocked a minute later");
  assert.equal(s.blocked(AT + 11_000).length, 2);
  assert.equal(s.all().length, 2);
  assert.equal(s.clear("a"), true);
  assert.equal(s.clear("a"), false);
  assert.equal(s.get("a"), undefined);
  assert.equal(s.events("a").length, 1, "the events stay after a clear");
});

test("the events are kept, the oldest dropped past the store's keep", () => {
  const s = store();
  for (let i = 0; i < 5; i++) s.record({ providerId: "x", status: 429, headers: { "Retry-After": String(i + 1) }, text: `rate limited ${i}` });
  const events = s.events("x", 50);
  assert.equal(events.length, 3, "the store keeps 3 per provider");
  assert.match(events[0]!.signal.raw, /rate limited 4/);
  assert.match(events[2]!.signal.raw, /rate limited 2/);
});

test("a bad file never throws: the store just forgets", () => {
  const s = new SQLiteQuotaStateStore(":memory:not-a-db", at);
  assert.equal(s.kind, "none");
  assert.equal(s.record({ providerId: "p", status: 429, text: "rate limited" })?.kind, "rate-limit", "the parse still happens");
  assert.equal(s.get("p"), undefined);
  assert.deepEqual(s.all(), []);
  s.close();
});