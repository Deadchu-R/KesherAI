import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { gunzipSync } from "node:zlib";
import { encodeJson } from "./library.js";
import { logSlowRoutes, loopLagLine, loopLagSnapshot, noteLoopLag, noteSlowRoute, resetSlowRouteStats, slowRouteLine, slowRouteSnapshot, startLoopLagMonitor } from "./perf-monitor.js";

test("slow-route counts per route, bounded, oldest dropped", () => {
  resetSlowRouteStats();
  noteSlowRoute("GET", "/a", 1500, 1);
  noteSlowRoute("GET", "/b", 2500, 2);
  noteSlowRoute("GET", "/a", 3000, 3);
  noteSlowRoute("GET", "/a", 1200, 4);
  const a = slowRouteSnapshot().find((s) => s.route === "GET /a");
  assert.deepEqual(a, { route: "GET /a", count: 3, slowestMs: 3000, lastMs: 1200, lastAt: 4 });
  assert.equal(slowRouteSnapshot()[0]?.route, "GET /a");
  // Cap of 2: /b is now the oldest, so /c pushes it out.
  noteSlowRoute("GET", "/c", 1100, 5, 2);
  assert.deepEqual(slowRouteSnapshot().map((s) => s.route).sort(), ["GET /a", "GET /c"]);
  resetSlowRouteStats();
});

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
