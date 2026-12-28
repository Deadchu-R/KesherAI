import { test } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { gunzipSync } from "node:zlib";
import { encodeJson } from "./library.js";
import { logSlowRoutes, loopLagLine, loopLagSnapshot, noteLoopLag, noteSlowRoute, resetSlowRoutes, slowRouteLine, slowRouteSnapshot, startLoopLagMonitor } from "./perf-monitor.js";

test("slow-route tally: counts per method + pattern, keeps max/last, sorted by count", () => {
  resetSlowRoutes();
  noteSlowRoute("GET", "/api/x/:id", 900, 1000);
  noteSlowRoute("GET", "/api/x/:id", 1200, 2000);
  noteSlowRoute("POST", "/api/x/:id", 500, 3000);
  noteSlowRoute("GET", "/api/y", 700, 4000);
  const snap = slowRouteSnapshot();
  assert.equal(snap.length, 3);
  assert.deepEqual(snap[0], { method: "GET", route: "/api/x/:id", count: 2, maxMs: 1200, lastMs: 1200, lastAt: 2000 });
  // Ties break by most recent first: /api/y (4000) before POST /api/x/:id (3000).
  assert.deepEqual(snap[1], { method: "GET", route: "/api/y", count: 1, maxMs: 700, lastMs: 700, lastAt: 4000 });
  assert.deepEqual(snap[2], { method: "POST", route: "/api/x/:id", count: 1, maxMs: 500, lastMs: 500, lastAt: 3000 });
  // The snapshot is a copy: mutating it does not change the tally.
  snap[0]!.count = 99;
  assert.equal(slowRouteSnapshot()[0]!.count, 2);
  resetSlowRoutes();
  assert.deepEqual(slowRouteSnapshot(), []);
});

test("slow-route tally: capped at 50, least recently seen dropped", () => {
  resetSlowRoutes();
  for (let i = 0; i < 51; i++) noteSlowRoute("GET", `/api/r${i}`, 900, 1000 + i);
  const snap = slowRouteSnapshot(100);
  assert.equal(snap.length, 50);
  assert.ok(!snap.some((e) => e.route === "/api/r0"), "the first (least recent) route is dropped");
  assert.ok(snap.some((e) => e.route === "/api/r50"));
  // Touching a route makes it recent again, so the next new route drops the other oldest one.
  noteSlowRoute("GET", "/api/r1", 900, 9999);
  noteSlowRoute("GET", "/api/r51", 900, 10000);
  const after = slowRouteSnapshot(100);
  assert.equal(after.length, 50);
  assert.ok(after.some((e) => e.route === "/api/r1"));
  assert.ok(!after.some((e) => e.route === "/api/r2"));
  resetSlowRoutes();
});

test("slow-route tally: keyed by pattern, never the raw URL", () => {
  resetSlowRoutes();
  noteSlowRoute("GET", "/api/chats/:id", 900, 1000);
  noteSlowRoute("GET", "/api/chats/:id", 1100, 2000);
  const snap = slowRouteSnapshot();
  assert.equal(snap.length, 1);
  assert.equal(snap[0]!.route, "/api/chats/:id");
  assert.equal(snap[0]!.count, 2);
  resetSlowRoutes();
});

test("slow-route tally: logSlowRoutes feeds it when a line is written", async () => {
  resetSlowRoutes();
  const app = Fastify();
  app.get("/api/slow/:id", async () => {
    await new Promise((r) => setTimeout(r, 1100));
    return { ok: true };
  });
  logSlowRoutes(app, () => undefined);
  await app.inject({ url: "/api/slow/42" });
  await app.inject({ url: "/api/slow/99" });
  const snap = slowRouteSnapshot();
  assert.equal(snap.length, 1);
  assert.equal(snap[0]!.method, "GET");
  assert.equal(snap[0]!.route, "/api/slow/:id");
  assert.equal(snap[0]!.count, 2);
  await app.close();
  resetSlowRoutes();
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
