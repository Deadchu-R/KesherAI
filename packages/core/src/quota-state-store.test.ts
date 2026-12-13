import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { parseQuotaSignal, SqliteQuotaStateStore, type QuotaSignal } from "./quota-state-store.js";

describe("parseQuotaSignal", () => {
  test("429 with Retry-After seconds is parsed and raw headers are preserved", () => {
    const s = parseQuotaSignal({
      provider: "gemini",
      status: 429,
      headers: { "Retry-After": "30", "X-RateLimit-Remaining": "0", "X-RateLimit-Limit": "60" },
      body: "",
      now: 1_700_000_000_000,
    });
    assert.equal(s.kind, "rate");
    assert.equal(s.status, 429);
    assert.equal(s.retryAfterMs, 30_000);
    assert.equal(s.remaining, 0);
    assert.equal(s.limit, 60);
    assert.equal(s.raw.status, 429);
    assert.equal(s.raw.headers?.["retry-after"], "30");
  });

  test("RESOURCE_EXHAUSTED in body is flagged even without 429", () => {
    const s = parseQuotaSignal({
      provider: "anthropic",
      status: 503,
      body: '{"error":{"status":"RESOURCE_EXHAUSTED","message":"quota exceeded"}}',
      now: 1_700_000_000_000,
    });
    assert.equal(s.kind, "quota");
    assert.equal(s.resourceExhausted, true);
    assert.equal(s.raw.body?.includes("RESOURCE_EXHAUSTED"), true);
  });

  test("x-ratelimit-reset as epoch seconds becomes resetAtMs", () => {
    const now = 1_700_000_000_000;
    const s = parseQuotaSignal({
      provider: "openai",
      headers: { "x-ratelimit-reset": "1700000060" },
      now,
    });
    assert.equal(s.resetAtMs, 1_700_000_060_000);
  });

  test("wrapper message alone still classifies rate limit and keeps raw message", () => {
    const s = parseQuotaSignal({
      provider: "ghostcli",
      message: "POST https://x/v1/chat → 429 Too Many Requests",
      now: 1_700_000_000_000,
    });
    assert.equal(s.kind, "rate");
    assert.equal(s.raw.message, "POST https://x/v1/chat → 429 Too Many Requests");
  });

  test("concurrency text without 429 is not classified as a limit", () => {
    const s = parseQuotaSignal({
      provider: "zai",
      message: "Your current concurrent conversation limit has been reached",
      now: 1_700_000_000_000,
    });
    assert.equal(s.kind, "unknown");
  });
});

describe("SqliteQuotaStateStore", () => {
  test("put/get round-trips a signal with all fields", () => {
    const db = new DatabaseSync(":memory:");
    const store = new SqliteQuotaStateStore(db);
    const signal: QuotaSignal = {
      provider: "gemini",
      kind: "quota",
      status: 429,
      retryAfterMs: 60_000,
      resetAtMs: 1_700_000_100_000,
      remaining: 0,
      limit: 100,
      resourceExhausted: true,
      at: 1_700_000_000_000,
      raw: { status: 429, headers: { "retry-after": "60" }, body: "RESOURCE_EXHAUSTED" },
    };
    store.put(signal);
    const got = store.get("gemini");
    assert.ok(got);
    assert.equal(got.kind, "quota");
    assert.equal(got.status, 429);
    assert.equal(got.retryAfterMs, 60_000);
    assert.equal(got.resetAtMs, 1_700_000_100_000);
    assert.equal(got.remaining, 0);
    assert.equal(got.limit, 100);
    assert.equal(got.resourceExhausted, true);
    assert.equal(got.raw.body, "RESOURCE_EXHAUSTED");
    store.close();
  });

  test("put replaces earlier signal for the same provider", () => {
    const db = new DatabaseSync(":memory:");
    const store = new SqliteQuotaStateStore(db);
    store.put({ provider: "p", kind: "rate", at: 1, raw: {} });
    store.put({ provider: "p", kind: "quota", at: 2, raw: {} });
    assert.equal(store.get("p")?.kind, "quota");
    assert.equal(store.list().length, 1);
    store.close();
  });

  test("list returns newest first and clear empties", () => {
    const db = new DatabaseSync(":memory:");
    const store = new SqliteQuotaStateStore(db);
    store.put({ provider: "a", kind: "rate", at: 10, raw: {} });
    store.put({ provider: "b", kind: "quota", at: 20, raw: {} });
    const list = store.list();
    assert.equal(list.length, 2);
    assert.equal(list[0].provider, "b");
    store.clear();
    assert.equal(store.list().length, 0);
    store.close();
  });
});