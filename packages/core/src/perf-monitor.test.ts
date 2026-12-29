import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { gunzipSync } from "node:zlib";
import { encodeJson } from "./library.js";
import { logSlowRoutes, loopLagLine, loopLagSnapshot, noteLoopLag, noteSlowRoute, resetSlowRoutes, slowRouteLine, slowRoutesSnapshot, startLoopLagMonitor, SLOW_ROUTES_MAX } from "./perf-monitor.js";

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

test("slow routes are counted per pattern: count, worst, last and last time", () => {
  resetSlowRoutes();
  noteSlowRoute("GET", "/api/x/:id", 1500, 1000);
  noteSlowRoute("GET", "/api/x/:id", 900, 2000);
  noteSlowRoute("GET", "/api/x/:id", 2400, 3000);
  noteSlowRoute("POST", "/api/x/:id", 1200, 4000);
  const rows = slowRoutesSnapshot();
  assert.equal(rows.length, 2);
  // Worst first: the GET row (2400) before the POST row (1200).
  assert.deepEqual(rows[0], { method: "GET", route: "/api/x/:id", count: 3, worstMs: 2400, lastMs: 2400, lastAt: 3000 });
  assert.deepEqual(rows[1], { method: "POST", route: "/api/x/:id", count: 1, worstMs: 1200, lastMs: 1200, lastAt: 4000 });
  // The snapshot is a copy: changing it does not change the counts.
  rows[0]!.count = 99;
  assert.equal(slowRoutesSnapshot()[0]!.count, 3);
  resetSlowRoutes();
});

test("the slow-route counts keep at most the cap, dropping the oldest", () => {
  resetSlowRoutes();
  for (let i = 0; i < SLOW_ROUTES_MAX + 5; i++) noteSlowRoute("GET", `/api/r${i}`, 1500, 1000 + i);
  const rows = slowRoutesSnapshot();
  assert.equal(rows.length, SLOW_ROUTES_MAX);
  assert.ok(!rows.some((r) => r.route === "/api/r0"), "the oldest route was dropped");
  assert.ok(rows.some((r) => r.route === `/api/r${SLOW_ROUTES_MAX + 4}`), "the newest route is kept");
  resetSlowRoutes();
});

test("the hook counts only slow answers, by pattern", async () => {
  resetSlowRoutes();
  const app = Fastify();
  logSlowRoutes(app, () => undefined);
  app.get("/api/t/:id", async () => {
    await new Promise((r) => setTimeout(r, 1100));
    return { ok: true };
  });
  app.get("/api/quick", async () => ({ ok: true }));
  await app.inject({ url: "/api/quick" });
  await app.inject({ url: "/api/t/secret-123?q=1" });
  await app.inject({ url: "/api/t/other-456" });
  await app.close();
  const rows = slowRoutesSnapshot();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.method, "GET");
  assert.equal(rows[0]!.route, "/api/t/:id");
  assert.equal(rows[0]!.count, 2);
  assert.ok(rows[0]!.worstMs >= 1100);
  assert.ok(rows[0]!.lastMs >= 1100);
  assert.ok(rows[0]!.worstMs >= rows[0]!.lastMs);
  resetSlowRoutes();
});
