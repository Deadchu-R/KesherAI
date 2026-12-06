import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { gunzipSync } from "node:zlib";
import { encodeJson } from "./library.js";
import { logSlowRoutes, loopLagLine, slowRouteLine, startLoopLagMonitor } from "./perf-monitor.js";

test("loop-lag line only above the threshold", () => {
  assert.equal(loopLagLine(150, 40), undefined);
  assert.equal(loopLagLine(Number.NaN, 0), undefined);
  assert.equal(loopLagLine(812.4, 230.6), "[perf] loop-lag ms=812 p99=231");
});

test("slow-route line: only slow answers, never live streams", () => {
  assert.equal(slowRouteLine("GET", "/api/x", 900, 200), undefined);
  assert.equal(slowRouteLine("GET", "/api/downloads/events", 60_000, 200), undefined);
  assert.equal(slowRouteLine("POST", "/api/task-inbox/:id/run", 1500.7, 200), "[perf] slow route=POST /api/task-inbox/:id/run ms=1501 status=200");
});

test("the hook logs the route pattern, not the address with its ids", async () => {
  const app = Fastify();
  const lines: string[] = [];
  logSlowRoutes(app, (l) => lines.push(l));
  app.get("/api/t/:id", async () => {
    await new Promise((r) => setTimeout(r, 1100));
    return { ok: true };
  });
  app.get("/api/quick", async () => ({ ok: true }));
  await app.inject({ url: "/api/quick" });
  await app.inject({ url: "/api/t/secret-123?q=1" });
  await app.close();
  assert.equal(lines.length, 1);
  assert.match(lines[0]!, /^\[perf\] slow route=GET \/api\/t\/:id ms=\d+ status=200$/);
});

test("the loop-lag watch sees a blocked loop", async () => {
  const lines: string[] = [];
  const stop = startLoopLagMonitor((l) => lines.push(l), 400);
  await new Promise((r) => setTimeout(r, 50));
  const until = Date.now() + 350;
  while (Date.now() < until) { /* hold the loop */ }
  await new Promise((r) => setTimeout(r, 500));
  stop();
  assert.ok(lines.some((l) => /^\[perf\] loop-lag ms=\d+/.test(l)), lines.join("\n"));
});

test("library files: big ones gzip off the main thread, small ones stay plain", async () => {
  assert.equal(await encodeJson({ a: 1 }), "{\"a\":1}");
  const big = { text: "x".repeat(100_000) };
  const body = await encodeJson(big);
  assert.ok(Buffer.isBuffer(body));
  assert.deepEqual(JSON.parse(gunzipSync(body).toString("utf8")), big);
});
