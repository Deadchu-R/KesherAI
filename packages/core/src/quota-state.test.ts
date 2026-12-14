import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { withLimits } from "@kesher/shared";
import { runClaude } from "./claude-exec.js";
import { runCodex } from "./codex-exec.js";
import { parseQuota, QuotaStore } from "./quota-state.js";

const now = Date.UTC(2026, 11, 14);

test("failed CLI events keep provider fields in memory and cap stderr", async () => {
  const error = { code: 429, headers: { "Retry-After": "32" }, message: "failed" };
  const options = (event: unknown) => ({
    cli: { program: process.execPath, pre: ["-e", `process.stdin.once("data", () => {
      process.stderr.write("x".repeat(5000) + "tail");
      console.log(JSON.stringify(${JSON.stringify(event)}));
      process.stdin.pause();
    });`] },
    cwd: process.cwd(), args: [], prompt: "p", env: {}, signal: AbortSignal.timeout(10000), onEvent: () => undefined,
  });
  const claude = await runClaude(options({ type: "result", is_error: true, result: "failed", error }));
  const codex = await runCodex(options({ type: "turn.failed", error }));
  for (const out of [claude, codex]) {
    assert.equal(out.stderr.length, 4000);
    assert.ok(out.stderr.endsWith("tail"));
    assert.equal(parseQuota(out.rawError, now)?.until, now + 32000);
    assert.ok(!JSON.stringify(out).includes("Retry-After"));
  }
});

test("nested ACP and CLI errors retain status, codes and retry timing", () => {
  const body = { error: { code: 429, status: "RESOURCE_EXHAUSTED", details: [{ retryDelay: "2.5s" }] } };
  const rpc = Object.assign(new Error("request failed"), { code: -32603, data: { body: JSON.stringify(body) } });
  const hit = parseQuota(new Error("prompt", { cause: rpc }), now)!;
  assert.equal(hit.status, 429);
  assert.deepEqual(hit.codes, [-32603, 429, "RESOURCE_EXHAUSTED"]);
  assert.equal(hit.until, now + 2500);
  const line = JSON.stringify({ type: "turn.failed", error: { ...body, headers: { "Retry-After": "41" } } });
  assert.equal(parseQuota(line, now)?.until, now + 41000);
  assert.equal(parseQuota("RESOURCE_EXHAUSTED\nRetry-After: 10", now)?.until, now + 10000);
  assert.equal(parseQuota({ status: 429 }, now)?.kind, "rate");
  assert.equal(parseQuota({ status: 403, message: "denied" }, now), undefined);
});

test("HTTP dates, remaining and reset headers", () => {
  const headers = new Headers({ "Retry-After": new Date(now + 60000).toUTCString() });
  assert.equal(parseQuota({ status: 429, headers }, now)?.until, now + 60000);
  const rateHeaders = { "X-RateLimit-Remaining-Requests": "0", "x-ratelimit-reset-requests": "1m5s" };
  assert.equal(parseQuota({ rateHeaders }, now)?.until, now + 65000);
  rateHeaders["X-RateLimit-Remaining-Requests"] = "3";
  assert.equal(parseQuota({ rateHeaders }, now), undefined);
});

for (const json of [false, true]) {
  test("restart restores failover without storing diagnostics " + (json ? "JSON" : "SQLite"), (t) => {
    const root = mkdtempSync(join(import.meta.dirname, "quota-test-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const file = join(root, "quota.db");
    const raw = { status: 429, body: "private diagnostic RESOURCE_EXHAUSTED", headers: { "retry-after": "90", other: "private header" } };
    const hit = parseQuota(raw, now)!;
    new QuotaStore(file, json).put("gemini", { ...hit, ...raw });
    const reopened = new QuotaStore(file, json);
    assert.deepEqual(reopened.read().gemini, hit);
    assert.equal(withLimits({ gemini: { open: true } }, reopened.active(now), now).gemini.open, false);
    assert.deepEqual(reopened.active(now + 90000), {});
    const fallback = json || !process.getBuiltinModule?.("node:sqlite");
    assert.equal(readFileSync(file + (fallback ? ".json" : "")).includes("private"), false);
  });
}
