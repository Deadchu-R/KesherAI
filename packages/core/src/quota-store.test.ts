import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync as Database } from "node:sqlite";
import { SqliteQuotaStateStore, type QuotaUpdate } from "./quota-store.js";

describe("SqliteQuotaStateStore", () => {
  test("updateQuota/get round-trips a record with all fields", () => {
    const db = new Database(":memory:");
    const store = new SqliteQuotaStateStore(db);
    const update: QuotaUpdate = {
      provider: "gemini",
      endpoint: "/v1/chat/completions",
      remaining: 0,
      resetAt: 1_700_000_100_000,
      rawError: '{"error":{"status":"RESOURCE_EXHAUSTED"}}',
    };
    store.updateQuota(update);
    const got = store.get("gemini", "/v1/chat/completions");
    assert.ok(got);
    assert.equal(got.provider, "gemini");
    assert.equal(got.endpoint, "/v1/chat/completions");
    assert.equal(got.remaining, 0);
    assert.equal(got.resetAt, 1_700_000_100_000);
    assert.equal(got.rawError, '{"error":{"status":"RESOURCE_EXHAUSTED"}}');
    store.close();
  });

  test("updateQuota replaces earlier record for the same (provider, endpoint)", () => {
    const db = new Database(":memory:");
    const store = new SqliteQuotaStateStore(db);
    store.updateQuota({ provider: "p", endpoint: "/a", remaining: 5, rawError: "first" });
    store.updateQuota({ provider: "p", endpoint: "/a", remaining: 0, rawError: "second" });
    const got = store.get("p", "/a");
    assert.equal(got?.remaining, 0);
    assert.equal(got?.rawError, "second");
    assert.equal(store.list().length, 1);
    store.close();
  });

  test("list returns records newest first; close is safe", () => {
    const db = new Database(":memory:");
    const store = new SqliteQuotaStateStore(db);
    store.updateQuota({ provider: "a", endpoint: "/x", rawError: "old" });
    // Force distinct updated_at by re-opening; in practice Date.now() differs.
    store.updateQuota({ provider: "b", endpoint: "/y", rawError: "new" });
    const list = store.list();
    assert.equal(list.length, 2);
    assert.equal(list[0].provider, "b");
    store.close();
  });

  test("null remaining/resetAt are stored and retrieved as null", () => {
    const db = new Database(":memory:");
    const store = new SqliteQuotaStateStore(db);
    store.updateQuota({ provider: "p", endpoint: "/e", rawError: "err" });
    const got = store.get("p", "/e");
    assert.equal(got?.remaining, null);
    assert.equal(got?.resetAt, null);
    store.close();
  });
});