import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { gunzipSync } from "node:zlib";
import { encodeJson } from "./library.js";
import { logSlowRoutes, loopLagLine, loopLagSnapshot, noteLoopLag, noteSlowRoute, resetSlowRouteCounts, slowRouteCounts, SLOW_ROUTE_CAP, slowRouteLine, startLoopLagMonitor } from "./perf-monitor.js";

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
  const stop = startLoopLagMonitor((l) => lines.push(l), 300);
  const seen = () => lines.some((l) => /^\[perf\] loop-lag ms=\d+/.test(l));
  // Hold the loop for a margin far above the threshold, then wait for the window that saw it (polling, up to 2 s).
  // Up to three holds: on a busy Windows CI runner one window was missed once (13.12) while the monitor works.
  for (let attempt = 0; attempt < 3 && !seen(); attempt++) {
    await new Promise((r) => setTimeout(r, 50));
    const until = Date.now() + 1000;
    while (Date.now() < until) { /* hold the loop */ }
    for (let i = 0; i < 40 && !seen(); i++) await new Promise((r) => setTimeout(r, 50));
  }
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

test("the loop-lag snapshot keeps the last window, the peak and how many windows passed the threshold", () => {
  const before = loopLagSnapshot();
  assert.equal(noteLoopLag(50, 1000), false);
  assert.equal(loopLagSnapshot().overCount, before.overCount);
  assert.equal(noteLoopLag(700, 2000), true);
  const s = loopLagSnapshot();
  assert.equal(s.lastMaxMs, 700);
  assert.ok(s.peakMs >= 700);
  assert.equal(s.lastOverAt, 2000);
  assert.equal(s.overCount, before.overCount + 1);
});

test("a serious stall calls onSerious once, not every window", async () => {
  const seen: number[] = [];
  const stop = startLoopLagMonitor(() => undefined, 300, (ms) => seen.push(ms));
  await new Promise((r) => setTimeout(r, 30));
  const until = Date.now() + 1100;
  while (Date.now() < until) { /* hold the loop */ }
  await new Promise((r) => setTimeout(r, 700));
  stop();
  assert.equal(seen.length, 1);
  assert.ok(seen[0]! >= 1000);
});

test("slow routes are counted per pattern, slowest first, capped", () => {
  resetSlowRouteCounts();
  noteSlowRoute("GET", "/api/a/:id", 1200, 1);
  noteSlowRoute("GET", "/api/a/:id", 3000.4, 2);
  noteSlowRoute("GET", "/api/b", 2000, 3);
  const got = slowRouteCounts();
  assert.deepEqual(got.map((c) => c.route), ["GET /api/a/:id", "GET /api/b"]);
  assert.deepEqual(got[0], { route: "GET /api/a/:id", count: 2, slowestMs: 3000, lastMs: 3000, lastAt: 2 });
  for (let i = 0; i < SLOW_ROUTE_CAP + 5; i++) noteSlowRoute("GET", "/r" + i, 1100, i);
  const capped = slowRouteCounts();
  assert.equal(capped.length, SLOW_ROUTE_CAP);
  assert.equal(capped.some((c) => c.route === "GET /api/b"), false);
  resetSlowRouteCounts();
});

test("the hook counts the pattern, never the real id", async () => {
  resetSlowRouteCounts();
  const app = Fastify();
  logSlowRoutes(app, () => {});
  app.get("/api/x/:id", async () => {
    await new Promise((r) => setTimeout(r, 1050));
    return "ok";
  });
  await app.inject({ method: "GET", url: "/api/x/secret-123?q=1" });
  await app.close();
  const got = slowRouteCounts();
  assert.equal(got.length, 1);
  assert.equal(got[0]?.route, "GET /api/x/:id");
  resetSlowRouteCounts();
});
