import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, unlinkSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { recordQuotaError, parseQuotaSignal, SqliteQuotaStateStore, type QuotaSignal } from "./quota-state-store.js";

describe("parseQuotaSignal", () => {
  test("ACP cause retains RPC and HTTP details across database reopen", () => {
    const dir = mkdtempSync(join(tmpdir(), "quota-test-"));
    const file = join(dir, "quota.sqlite");
    const body = JSON.stringify({ error: { message: "x".repeat(5000), status: "RESOURCE_EXHAUSTED" } });
    const cause = Object.assign(new Error("RPC failure"), {
      code: -32000,
      data: { response: { status: 429, body, rateHeaders: {
        "Retry-After": "17", "X-RateLimit-Remaining-Requests": "0", "X-RateLimit-Limit-Requests": "50",
        "X-RateLimit-Reset-Requests": "1m2s", "X-RateLimit-Other": "a".repeat(250),
      } } },
    });
    recordQuotaError(file, "acp", new Error("CLI failed", { cause }));
    const store = new SqliteQuotaStateStore(new DatabaseSync(file));
    try {
      const s = store.get("acp")!;
      assert.equal(s.status, 429);
      assert.equal(s.kind, "quota");
      assert.equal(s.resourceExhausted, true);
      assert.equal(s.retryAfterMs, 17000);
      assert.equal(s.remaining, 0);
      assert.equal(s.limit, 50);
      assert.equal(s.resetAtMs, s.at + 62000);
      assert.equal(s.raw.body, body);
      assert.equal(s.raw.message, "CLI failed");
      assert.ok(s.raw.messages?.includes("RPC failure"));
      assert.deepEqual(s.raw.codes, [-32000, 429, "RESOURCE_EXHAUSTED"]);
      assert.equal(s.raw.headers?.["x-ratelimit-other"], "a".repeat(250));
    } finally {
      store.close();
      unlinkSync(file);
      rmdirSync(dir);
    }
  });

  test("CLI stderr carries HTTP date and JSON error codes", () => {
    const stderr = 'HTTP 429\nRetry-After: Sun, 06 Nov 1994 08:49:37 GMT\nX-RateLimit-Remaining: 0\n{"error":{"code":"RESOURCE_EXHAUSTED"}}';
    const s = parseQuotaSignal({ provider: "cli", error: { stderr }, now: Date.parse("1994-11-06T08:49:30Z") });
    assert.equal(s.retryAfterMs, 7000);
    assert.equal(s.remaining, 0);
    assert.equal(s.status, 429);
    assert.equal(s.raw.message, stderr);
    assert.deepEqual(s.raw.codes, ["RESOURCE_EXHAUSTED"]);
  });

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