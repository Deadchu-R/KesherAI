import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { countTokensOf, openTelemetry, TelemetryDb, TelemetryFile } from "./telemetry-db.js";

test("without node:sqlite the telemetry goes to telemetry.jsonl, survives a reopen and prunes", () => {
  const dir = mkdtempSync(join(tmpdir(), "kesher-telemetry-"));
  try {
    const noSqlite = (): TelemetryDb => { throw new Error("no node:sqlite"); };
    const store = openTelemetry(dir, noSqlite);
    assert.ok(store instanceof TelemetryFile);
    store.log("main", { input_tokens: 100, cache_read_input_tokens: 60 });
    store.log("cache-keep-alive", { action: "switch-1h", cache_read_input_tokens: 5 });
    const again = openTelemetry(dir, noSqlite);
    assert.equal(again.rows().length, 2);
    assert.equal(again.cacheRead().hitRatio, 0.6);
    assert.equal(again.cacheKeepAlive().switches1h, 1);
    again.prune(Date.now() + 1000);
    assert.equal(openTelemetry(dir, noSqlite).rows().length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the telemetry table has surface, usage and tokens, and count_tokens results land in it", () => {
  let at = 1_000;
  const db = new TelemetryDb(":memory:", () => at);
  // A count_tokens answer as Anthropic sends it: the usage fields, and the count in input_tokens.
  db.logCountTokens("main", { input_tokens: 12_345, model: "claude-x" });
  at = 2_000;
  db.logCountTokens("api", { input_tokens: 900, cache_read_input_tokens: 700 });

  const all = db.rows();
  assert.equal(all.length, 2);
  assert.deepEqual(all[0]!.surface, "api");
  assert.equal(all[0]!.tokens, 900);
  assert.equal(all[0]!.usage.cache_read_input_tokens, 700);
  assert.equal(all[0]!.at, 2_000);

  // Per surface: only the main chat's rows.
  const main = db.rows("main");
  assert.equal(main.length, 1);
  assert.equal(main[0]!.tokens, 12_345);
  db.close();
});

test("countTokensOf reads input_tokens and log stores every usage field as JSON", () => {
  assert.equal(countTokensOf({ input_tokens: 42 }), 42);
  assert.equal(countTokensOf({}), 0);

  const db = new TelemetryDb(":memory:");
  const usage = {
    input_tokens: 10,
    output_tokens: 0,
    cache_creation_input_tokens: 900,
    cache_read_input_tokens: 3_000,
    cache_creation: { ephemeral_5m_input_tokens: 900, ephemeral_1h_input_tokens: 0 },
    service_tier: "standard",
  };
  db.log("helper", usage);
  const [row] = db.rows("helper");
  assert.deepEqual(row!.usage, usage);
  assert.equal(row!.tokens, 10);
  db.close();
});

test("a failed telemetry write never throws", () => {
  const db = new TelemetryDb(":memory:");
  db.close();
  // After close the write fails; it must be swallowed, not thrown at the caller.
  assert.doesNotThrow(() => db.log("main", { input_tokens: 1 }));
});

test("cacheKeepAlive sums the measured keep-alives and prune drops old rows", () => {
  let now = 1_000;
  const db = new TelemetryDb(":memory:", () => now);
  db.log("cache-keep-alive", { cache_read_input_tokens: 4000, cache_creation_input_tokens: 0, action: "keep-alive", mode: "5m" }, 4000);
  now = 2_000;
  db.log("cache-keep-alive", { cache_read_input_tokens: 4000, cache_creation_input_tokens: 4000, action: "switch-1h", mode: "1h" }, 4000);
  db.log("main", { input_tokens: 10, cache_read_input_tokens: 999 });
  assert.deepEqual(db.cacheKeepAlive(), { keepAlives: 2, switches1h: 1, readTokens: 8000, writeTokens: 4000 });
  assert.equal(db.cacheKeepAlive(2_000).keepAlives, 1);
  db.prune(2_000);
  assert.equal(db.rows().length, 2);
  db.close();
  assert.deepEqual(db.cacheKeepAlive(), { keepAlives: 0, switches1h: 0, readTokens: 0, writeTokens: 0 });
});

test("cacheRead measures the real answers' cache reads and the controlled model switches", () => {
  const db = new TelemetryDb(":memory:", () => 1_000);
  db.log("main", { input_tokens: 1000, cache_read_input_tokens: 800, cache_creation_input_tokens: 100 });
  db.log("helper", { input_tokens: 1000, cache_read_input_tokens: 0, cache_creation_input_tokens: 1000 });
  db.log("cache-keep-alive", { cache_read_input_tokens: 5000 }, 5000);
  db.log("model-switch", { from: "a", to: "b", reason: "limit", cache_creation_estimate: 1000 }, 0);
  assert.deepEqual(db.cacheRead(), { calls: 2, promptTokens: 2000, readTokens: 800, writeTokens: 1100, hitRatio: 0.4, modelSwitches: 1, switchRewriteTokens: 1000 });
  assert.equal(db.cacheRead(2_000).calls, 0);
  assert.equal(db.cacheRead(2_000).hitRatio, 0);
});
